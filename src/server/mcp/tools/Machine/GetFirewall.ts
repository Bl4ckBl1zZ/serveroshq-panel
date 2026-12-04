/** App\Mcp\Tools\Machine\GetFirewall (app/Mcp/Tools/Machine/GetFirewall.php). */
import { Firewall } from '@/server/support/Firewall';
import { ServerWork } from './ServerWork';
import type { McpContext } from '../../McpContext';
import type { JsonSchema } from '../../Schema';
import { Tool, type ToolResult } from '../../Tool';

export class GetFirewall extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Machine\\GetFirewall';

    name(): string {
        return "get_firewall";
    }

    title(): string {
        return "See a machine’s firewall and open ports";
    }

    description(): string {
        return "Shows the machine’s firewall (ufw, nftables or iptables), whether it is on and blocks by default, its rules, and each port listening beyond the machine itself with its exposure: open (anyone on the internet can connect), restricted (only some addresses), blocked, docker (published by a Docker container, which the firewall doesn’t filter) or unknown (rules ServerOS can’t read may decide). what names a database or cache that usually shouldn’t face the internet; ssh marks SSH, which close_port refuses. unavailable says why ports can’t be closed on it, if they can’t. From the last scan (scannedAt): rescan_machine refreshes it. Older daemons don’t report the firewall (supported is false): every port bound beyond loopback then has exposure null and may be reachable.";
    }

    override inputSchema(): JsonSchema {
        return {"type": "object", "properties": {"machine": {"type": "string", "description": "The machine: its id or its name (as list_machines shows).", "maxLength": 120}}, "additionalProperties": false, "required": ["machine"]} as JsonSchema;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<ToolResult> {
        const data = await this.validate(args, { machine: ['required', ServerWork.reference()] });
        const machine = await context.machine(data.machine);
        const view = Firewall.view(machine);
        let firewall: Record<string, unknown> | null = null;
        if (view !== null) {
            const { presets: _presets, ...rest } = view as unknown as Record<string, unknown>;
            firewall = rest;
        }

        return {
            machine: { id: machine.id, name: machine.name },
            scannedAt: machine.inventory_scanned_at?.toIso8601String() ?? null,
            firewall,
            note: view === null ? 'The machine hasn’t reported a scan yet.' : null,
        };
    }
}
