/** App\Mcp\Tools\Machine\CloudServerView (app/Mcp/Tools/Machine/CloudServerView.php): how the tools show a server being made. */
import type { IntegrationOperation } from '@/server/models/IntegrationOperation';
import { IntegrationServer } from '@/server/models/IntegrationServer';
import { ServerOperations } from '@/server/support/Integrations/Servers/ServerOperations';

export const CloudServerView = {
    async operation(operation: IntegrationOperation): Promise<Record<string, unknown>> {
        const props = await ServerOperations.props(operation);
        const server = await IntegrationServer.query().where('integration_id', operation.integration_id).where('server_id', operation.server_id).first();

        return {
            operation: {
                id: props.id,
                state: props.state,
                name: props.name,
                account: props.integrationId,
                serverId: props.serverId,
                steps: props.steps,
                error: props.error,
                createdAt: props.createdAt,
                finishedAt: props.finishedAt,
            },
            machineId: props.machineId,
            enrolmentId: server?.daemon_enrolment_id ?? null,
        };
    },
};
