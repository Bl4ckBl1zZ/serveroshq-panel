/** App\Mcp\Tools\Machine\ListPackageUpdates (app/Mcp/Tools/Machine/ListPackageUpdates.php). */
import { packages as updatePackages } from '@/server/http/controllers/UpdatesController';
import type { Machine } from '@/server/models/Machine';
import { MachinePackageUpdate } from '@/server/models/MachinePackageUpdate';
import { MachineView } from './MachineView';
import { ServerWork } from './ServerWork';
import type { McpContext } from '../../McpContext';
import type { JsonSchema } from '../../Schema';
import { Tool, type ToolResult } from '../../Tool';

const filled = (v: unknown): boolean => v !== null && v !== undefined && !(typeof v === 'string' && v.trim() === '');
const bool = (v: unknown): boolean => v === true || v === 1 || v === '1' || v === 'true' || v === 'on' || v === 'yes';

export class ListPackageUpdates extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Machine\\ListPackageUpdates';

    name(): string {
        return "list_package_updates";
    }

    title(): string {
        return "List OS updates across machines";
    }

    description(): string {
        return "Lists the operating system package updates waiting across the workspace’s machines, one entry per package, as each machine’s last check found it (machines are checked about once a day; check_updates asks one now). Each package has whether it’s a security update, the machines it waits on, the versions offered (each with the OS release and the machines offering it: exact versions in create_package_rollout must be one of these), the versions installed now, and the machines holding it at its version. Also a summary (updates, packages, security, machines with updates, machines never checked, machines needing a restart, the oldest check) and each machine’s counts. Filter with security (only security updates), machine (one machine’s id or name) and query (part of a package name). Up to limit packages (default 100) from offset.";
    }

    override inputSchema(): JsonSchema {
        return {"type": "object", "properties": {"security": {"type": "boolean", "description": "Only security updates."}, "machine": {"type": "string", "description": "Only updates waiting on this machine: its id or name.", "maxLength": 120}, "query": {"type": "string", "description": "Only packages whose name contains this.", "maxLength": 120}, "limit": {"type": "integer", "description": "How many packages to return (1–500, default 100).", "minimum": 1, "maximum": 500}, "offset": {"type": "integer", "description": "How many to skip, for the next page (default 0).", "minimum": 0}}, "additionalProperties": false} as JsonSchema;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<ToolResult> {
        const data = await this.validate(args, {
            security: ['sometimes', 'boolean'],
            machine: ['sometimes', 'nullable', ServerWork.reference()],
            query: ['sometimes', 'nullable', 'string', 'max:120'],
            limit: ['sometimes', 'integer', 'min:1', 'max:500'],
            offset: ['sometimes', 'integer', 'min:0'],
        });

        let machines: Machine[] = await context.workspace.machines().whereNotNull('uid').orderBy('name').get();
        if (filled(data.machine)) {
            const only = await context.machine(data.machine);
            machines = machines.filter((m) => m.id === only.id);
        }
        const rows = await MachinePackageUpdate.query()
            .whereIn(
                'machine_id',
                machines.map((m) => m.id),
            )
            .orderBy('name')
            .select('machine_id', 'name', 'installed', 'candidate', 'security')
            .get();

        const names = new Map(machines.map((m) => [m.id, m.name]));
        const search = String(data.query ?? '').trim().toLowerCase();
        const packages = (await updatePackages(machines, rows))
            .filter((p) => !bool(data.security ?? false) || p.security)
            .filter((p) => search === '' || p.name.toLowerCase().includes(search));

        const offset = Math.trunc(Number(data.offset ?? 0));
        const page = packages.slice(offset, offset + Math.trunc(Number(data.limit ?? 100)));
        const machineRef = (id: number) => ({ id, name: names.get(id) ?? null });

        const checked = machines.filter((m) => m.updates_checked_at !== null && m.updates_checked_at !== undefined);
        const perMachine = new Set(rows.map((row) => row.machine_id + '|' + row.name));
        const securityPerMachine = new Set(rows.filter((row) => row.security === true).map((row) => row.machine_id + '|' + row.name));
        let oldest: (typeof checked)[number]['updates_checked_at'] = null;
        for (const m of checked) {
            if (oldest === null || m.updates_checked_at!.lessThan(oldest)) oldest = m.updates_checked_at!;
        }

        return {
            summary: {
                updates: perMachine.size,
                packages: new Set(rows.map((row) => row.name)).size,
                security: securityPerMachine.size,
                machinesWithUpdates: new Set(rows.map((row) => row.machine_id)).size,
                machines: machines.length,
                neverChecked: machines.length - checked.length,
                rebootRequired: machines.filter((m) => m.reboot_required === true).length,
                oldestCheck: oldest?.toIso8601String() ?? null,
            },
            total: packages.length,
            count: page.length,
            offset,
            more: offset + page.length < packages.length,
            packages: page.map((p) => ({
                name: p.name,
                security: p.security,
                machines: p.machineIds.map(machineRef),
                versions: p.versions.map((v) => ({ version: v.version, osRelease: v.release, os: v.os, machines: v.machineIds.map(machineRef) })),
                installed: p.installed,
                heldOn: p.heldOn.map(machineRef),
            })),
            machines: machines.map((m) => ({ id: m.id, name: m.name, ...MachineView.updateSummary(m) })),
            url: context.url('/updates'),
        };
    }
}
