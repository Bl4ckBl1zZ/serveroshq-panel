/** App\Mcp\Tools\Machine\ClearMachineData (app/Mcp/Tools/Machine/ClearMachineData.php). */
import { isDatabaseError } from '@/server/http/controllers/LogController';
import { MachineDataEraser, type StartResult } from '@/server/support/Machines/MachineDataEraser';
import { ToolError } from '../../ToolError';
import { ServerWork } from './ServerWork';
import type { McpContext } from '../../McpContext';
import type { JsonSchema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool, type ToolResult } from '../../Tool';

export class ClearMachineData extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Machine\\ClearMachineData';

    name(): string {
        return "clear_machine_data";
    }

    title(): string {
        return "Clear a machine’s collected data";
    }

    description(): string {
        return "Deletes what a machine has sent ServerOS, while it stays connected: logs (its stored log lines and their counts), metrics (its CPU, memory, disk and per-service usage history) and services (services discovery found that nobody adopted or deployed, with its ports, scheduled tasks and firewall rules; ServerOS finds what’s running again on the next scan, which is asked for straight away). Kept: the connection, settings, adopted and deployed services, deploy history, backups, monitors, status pages, service groups and the names and icons given to services. Big clears run in the background. Can’t be undone: ask the person first, then pass confirm set to the machine’s name exactly. With confirm empty (\"\") it changes nothing and says how much of each kind there is, to tell the person.";
    }

    override inputSchema(): JsonSchema {
        return {"type": "object", "properties": {"machine": {"type": "string", "description": "The machine: its id or its name (as list_machines shows).", "maxLength": 120}, "kinds": {"type": "array", "items": {"type": "string", "description": "A kind of collected data.", "enum": ["logs", "metrics", "services"]}, "description": "What to clear: logs, metrics, services, or any mix.", "maxItems": 3}, "confirm": {"type": "string", "description": "Type the machine’s name exactly, to confirm. Ask the person first: this can’t be undone.", "maxLength": 200}}, "additionalProperties": false, "required": ["machine", "kinds", "confirm"]} as JsonSchema;
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    override destructive(): boolean {
        return true;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<ToolResult> {
        const eraser = MachineDataEraser.make();
        const data = await this.validate(args, {
            machine: ['required', ServerWork.reference()],
            kinds: ['required', 'array', 'min:1'],
            'kinds.*': ['string', 'in:' + MachineDataEraser.KINDS.join(',')],
            confirm: ['nullable', 'string', 'max:200'],
        });
        const machine = await context.machine(data.machine);
        const kinds = MachineDataEraser.only(data.kinds as unknown[]);

        const summary = await eraser.summary(machine);
        const sizes = [
            kinds.includes(MachineDataEraser.LOGS)
                ? summary.logs.unavailable
                    ? 'logs (the workspace’s own log store isn’t answering right now)'
                    : Math.trunc(summary.logs.lines ?? 0).toLocaleString('en-US') + ' log lines'
                : null,
            kinds.includes(MachineDataEraser.METRICS) ? summary.metrics.readings.toLocaleString('en-US') + ' usage readings' : null,
            kinds.includes(MachineDataEraser.SERVICES) ? summary.services.discovered + ' discovered services' : null,
        ].filter((size): size is string => size !== null);
        ServerWork.confirm(data, machine.name, 'machine', 'This deletes ' + sizes.join(', ') + ' from ' + machine.name + ' and can’t be undone. The machine stays connected.');

        let result: StartResult;
        try {
            result = await eraser.start(machine, kinds, context.user);
        } catch (e) {
            if (!isDatabaseError(e)) throw e;
            throw new ToolError(`Couldn’t reach where ${machine.name}’s logs are kept. Nothing was cleared from there; try again once it’s back.`);
        }
        await context.record('machine.data_clear', machine.name, machine, MachineDataEraser.activityMeta(result.counts, result.queued));

        return {
            machine: { id: machine.id, name: machine.name },
            queued: result.queued,
            [result.queued ? 'clearing' : 'cleared']: result.counts,
            note:
                (result.queued ? 'Clearing in the background; it takes a few minutes for millions of lines.' : 'Cleared.') +
                ' The machine stays connected.' +
                (kinds.includes(MachineDataEraser.SERVICES) ? ' ServerOS will find what’s running again on the next scan.' : ''),
        };
    }
}
