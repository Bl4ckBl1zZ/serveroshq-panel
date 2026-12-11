/** App\Mcp\Tools\Machine\GetUpdatesResult (app/Mcp/Tools/Machine/GetUpdatesResult.php). */
import { DaemonJob } from '@/server/models/DaemonJob';
import { PackageUpdates } from '@/server/support/Machines/PackageUpdates';
import { ToolError } from '../../ToolError';
import { MachineView } from './MachineView';
import { ServerWork } from './ServerWork';
import type { McpContext } from '../../McpContext';
import type { JsonSchema } from '../../Schema';
import { Tool, type ToolResult } from '../../Tool';

const filled = (v: unknown): boolean => v !== null && v !== undefined && !(typeof v === 'string' && v.trim() === '');

export class GetUpdatesResult extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Machine\\GetUpdatesResult';

    name(): string {
        return "get_updates_result";
    }

    title(): string {
        return "Get an updates check or install";
    }

    description(): string {
        return "Follows an operating system updates job on a machine (from check_updates, install_updates or reboot_machine): its state (queued, running, succeeded, failed, or stale when the daemon has gone quiet), the last lines of its log, any error, and once it has a result, the report: package manager, every waiting package (name, from and to versions, security or not), how many are security updates, whether a reboot is needed, and whether they were installed. Leave job out for the machine’s latest check or install (a reboot needs its job id). canPick says whether install_updates can take a list of packages on this machine. Each package lists the services installing it may restart, when the daemon can tell (services is null when it can’t). waiting sums that up for the updates waiting now: mayRestart (certain when the package ships the service’s unit file), the services the machine protects, the updates held back from scheduled installs because of them, and installs scheduled for later.";
    }

    override inputSchema(): JsonSchema {
        return {"type": "object", "properties": {"machine": {"type": "string", "description": "The machine: its id or its name (as list_machines shows).", "maxLength": 120}, "job": {"type": "string", "description": "The job id (jobId from check_updates or install_updates, or the job id from reboot_machine). Leave out for the latest check or install.", "maxLength": 64}, "log_lines": {"type": "integer", "description": "How many of the last log lines to include (0–300, default 60).", "minimum": 0, "maximum": 300}}, "additionalProperties": false, "required": ["machine"]} as JsonSchema;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<ToolResult> {
        const data = await this.validate(args, {
            machine: ['required', ServerWork.reference()],
            job: ['sometimes', 'nullable', 'uuid'],
            log_lines: ['sometimes', 'integer', 'min:0', 'max:300'],
        });
        const machine = await context.machine(data.machine);

        const query = () => DaemonJob.query().where('machine_id', machine.id).whereIn('kind', MachineView.UPDATE_KINDS);
        const job = filled(data.job)
            ? await query().whereKey(String(data.job)).first()
            : await query().whereIn('kind', ['package_updates', 'package_install', 'package_install_versions']).orderByDesc('created_at').first();
        if (job === null) {
            throw new ToolError(filled(data.job) ? `No updates job “${data.job}” on ${machine.name}.` : `${machine.name} hasn’t been checked for updates yet. check_updates does that.`);
        }

        return {
            machine: { id: machine.id, name: machine.name },
            ...MachineView.updatesJob(machine, job, Math.trunc(Number(data.log_lines ?? 60))),
            // What the waiting updates may restart, what's protected and held back, and installs planned for later.
            waiting: await PackageUpdates.plan(machine),
        };
    }
}
