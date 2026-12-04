/** App\Mcp\Tools\Machine\GetMachineConnectionStatus (app/Mcp/Tools/Machine/GetMachineConnectionStatus.php). */
import { state as connectState } from '@/server/http/controllers/DaemonConnectController';
import { DaemonEnrolment } from '@/server/models/DaemonEnrolment';
import { MachinePolicies } from '@/server/support/Machines/MachinePolicies';
import { WorkspacePermission, type WorkspacePermission as Permission } from '@/server/enums/WorkspacePermission';
import { ToolError } from '../../ToolError';
import { ServerWork } from './ServerWork';
import type { McpContext } from '../../McpContext';
import type { JsonSchema } from '../../Schema';
import { Tool, type ToolResult } from '../../Tool';

const NEXT: Record<string, string> = {
    waiting: 'The install command hasn’t been run yet (or is still running). Check again in a little while.',
    expired: 'The command expired before the machine enrolled. add_machine gives a new one.',
    enrolled: 'The daemon enrolled and is connecting to ServerOS.',
    connected: 'Connected; the first scan of its services is under way.',
    discovered: 'Connected and scanned. get_machine shows it.',
};

export class GetMachineConnectionStatus extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Machine\\GetMachineConnectionStatus';

    name(): string {
        return "get_machine_connection_status";
    }

    title(): string {
        return "Check on a machine being connected";
    }

    description(): string {
        return "Follows a machine being connected with add_machine, by the enrolmentId it returned. state is waiting (command not run yet), expired (not used within 15 minutes), enrolled (daemon installed, connecting), connected (reporting, first scan under way) or discovered (done). Once enrolled it gives the new machine’s id and name, and once discovered how many services and listening ports were found.";
    }

    override inputSchema(): JsonSchema {
        return {"type": "object", "properties": {"enrolment": {"type": "integer", "description": "The enrolmentId from add_machine.", "minimum": 1}}, "additionalProperties": false, "required": ["enrolment"]} as JsonSchema;
    }

    override permission(): Permission | null {
        return WorkspacePermission.ManageMachines;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<ToolResult> {
        const data = await this.validate(args, { enrolment: ['required', 'integer', 'min:1'] });
        await ServerWork.throttle(context, 'connect-status', 60);

        const id = Math.trunc(Number(data.enrolment));
        const enrolment = await DaemonEnrolment.query().where('workspace_id', context.workspace.id).find(id);
        if (enrolment === null) {
            throw new ToolError(`No machine connection #${data.enrolment} in ${context.workspace.name}. add_machine starts one.`);
        }

        const machine = enrolment.machine_id === null || enrolment.machine_id === undefined ? null : await context.workspace.machines().find(enrolment.machine_id);
        const discovery = machine === null || (await MachinePolicies.for(machine)).discovery;
        const state = connectState(enrolment, machine, discovery);
        const inventory = (machine?.inventory ?? {}) as Record<string, unknown>;
        const listeners = inventory.listeners;

        return {
            enrolmentId: enrolment.id,
            state,
            expiresAt: enrolment.expires_at!.toIso8601String(),
            machine: machine === null ? null : { id: machine.id, name: machine.name, url: context.url(`/machines/${machine.id}`) },
            services: machine === null ? 0 : machine.services_count,
            listeners: machine === null ? 0 : Array.isArray(listeners) ? listeners.length : listeners !== null && typeof listeners === 'object' ? Object.keys(listeners).length : 0,
            discovery,
            next: NEXT[state],
        };
    }
}
