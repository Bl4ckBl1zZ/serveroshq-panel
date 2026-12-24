/** App\Mcp\Tools\Machine\GetCloudServerOperation (app/Mcp/Tools/Machine/GetCloudServerOperation.php). */
import { WorkspacePermission } from '@/server/enums/WorkspacePermission';
import { IntegrationOperation } from '@/server/models/IntegrationOperation';
import { ServerOperations } from '@/server/support/Integrations/Servers/ServerOperations';
import { CloudServerView } from './CloudServerView';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { Tool, type ToolResult } from '../../Tool';
import { ToolError } from '../../ToolError';

export class GetCloudServerOperation extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Machine\\GetCloudServerOperation';

    name(): string {
        return 'get_cloud_server_operation';
    }

    title(): string {
        return 'Check on a cloud server being made';
    }

    description(): string {
        return 'Follows a server being made with create_cloud_server, by its operation’s id. state is queued, running, done (it joined; machineId is its machine) or failed (error says why). steps has each part (create, boot, install) as todo, current, done or failed. A server that failed after it was made is still in the cloud account, and billed: tell the person to look at it there.';
    }

    override inputSchema(): JsonSchema {
        return Schema.object({ operation: Schema.integer('The operation’s id, from create_cloud_server.', 1) }, ['operation']);
    }

    override permission(): WorkspacePermission {
        return WorkspacePermission.ManageMachines;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<ToolResult> {
        const data = await this.validate(args, { operation: ['required', 'integer', 'min:1'] });
        await ServerOperations.expireLost();

        const operation = await IntegrationOperation.query()
            .where('kind', ServerOperations.CREATE)
            .whereHas('integration', (query) => query.where('workspace_id', context.workspace.id))
            .find(Math.trunc(Number(data.operation)));
        if (operation === null) {
            throw new ToolError(`No cloud server operation #${data.operation} in ${context.workspace.name}. create_cloud_server starts one.`);
        }

        return CloudServerView.operation(operation);
    }
}
