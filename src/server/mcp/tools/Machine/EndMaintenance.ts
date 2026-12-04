/** App\Mcp\Tools\Machine\EndMaintenance (app/Mcp/Tools/Machine/EndMaintenance.php). */
import { MaintenanceWindow } from '@/server/models/MaintenanceWindow';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { ScheduledMaintenance } from '@/server/support/Maintenance/ScheduledMaintenance';
import { ToolError } from '../../ToolError';
import { ServerWork } from './ServerWork';
import type { McpContext } from '../../McpContext';
import type { JsonSchema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool, type ToolResult } from '../../Tool';

export class EndMaintenance extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Machine\\EndMaintenance';

    name(): string {
        return "end_maintenance";
    }

    title(): string {
        return "End maintenance on a machine";
    }

    description(): string {
        return "Ends a machine’s maintenance window now, so alerts and event workflows about it are back on straight away. Does nothing if it isn’t in maintenance (the answer says so). With planned (an id from get_machine’s plannedMaintenance), calls off that planned window instead, or ends it if it’s under way.";
    }

    override inputSchema(): JsonSchema {
        return {"type": "object", "properties": {"machine": {"type": "string", "description": "The machine: its id or its name (as list_machines shows).", "maxLength": 120}, "planned": {"type": "integer", "description": "Call off this planned window (its id from get_machine’s plannedMaintenance)."}}, "additionalProperties": false, "required": ["machine"]} as JsonSchema;
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    override idempotent(): boolean {
        return true;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<ToolResult> {
        const data = await this.validate(args, { machine: ['required', ServerWork.reference()], planned: ['nullable', 'integer'] });
        const machine = await context.machine(data.machine);

        if (data.planned !== undefined && data.planned !== null) {
            const window = await MaintenanceWindow.query().where('machine_id', machine.id).whereKey(Math.trunc(Number(data.planned))).first();
            if (window === null) {
                throw new ToolError(`There’s no planned maintenance ${data.planned} on ${machine.name}. get_machine lists them under plannedMaintenance.`);
            }
            const was = ['scheduled', 'active'].includes(window.state);
            await context.within(() => ScheduledMaintenance.make().cancel(window, context.user));

            return {
                machine: { id: machine.id, name: machine.name },
                calledOff: was,
                note: was ? null : 'That one had already ' + (window.state === 'cancelled' ? 'been called off.' : 'finished.'),
            };
        }

        const was = machine.inMaintenance();
        if (was) {
            await machine.forceFill({ maintenance_until: null, maintenance_reason: null }).save();
            await context.record('machine.maintenance_end', machine.name, machine);
        } else {
            AuditContext.nothingChanged();
        }

        return { machine: { id: machine.id, name: machine.name }, ended: was, note: was ? null : `${machine.name} wasn’t in maintenance.` };
    }
}
