/** App\Mcp\Tools\Machine\DeleteCloudServer (app/Mcp/Tools/Machine/DeleteCloudServer.php). */
import { BackupDestination } from '@/server/models/BackupDestination';
import type { Integration } from '@/server/models/Integration';
import { Capability } from '@/server/support/Integrations/Capability';
import { IntegrationFailed } from '@/server/support/Integrations/IntegrationFailed';
import '@/server/support/Integrations/IntegrationProviders';
import { CloudServers } from '@/server/support/Integrations/Servers/CloudServers';
import { ServerOperations } from '@/server/support/Integrations/Servers/ServerOperations';
import { MachineMoves } from '@/server/support/Machines/MachineMoves';
import { ServerWork } from './ServerWork';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool, type ToolResult } from '../../Tool';
import { ToolError } from '../../ToolError';

export class DeleteCloudServer extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Machine\\DeleteCloudServer';

    name(): string {
        return 'delete_cloud_server';
    }

    title(): string {
        return 'Delete a machine and its cloud server';
    }

    description(): string {
        return 'Deletes a machine’s server at its cloud provider, with everything on its disk, and removes the machine from ServerOS. Only for machines linked to a server in a connected cloud account; remove_machine disconnects any machine and leaves its server running. Can’t be undone: ask the person first, then pass confirm set to the machine’s name exactly. With confirm empty ("") it changes nothing and says what would go.';
    }

    override inputSchema(): JsonSchema {
        return Schema.object({ machine: Schema.machine(), confirm: Schema.confirm('the machine’s name') }, ['machine', 'confirm']);
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    override destructive(): boolean {
        return true;
    }

    override openWorld(): boolean {
        return true;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<ToolResult> {
        const data = await this.validate(args, { machine: ['required', ServerWork.reference()], confirm: ['nullable', 'string', 'max:200'] });
        const machine = await context.machine(data.machine);
        const linked = await CloudServers.able(machine, Capability.DeleteServers);
        if (linked === null) {
            throw new ToolError(`${machine.name} isn’t linked to a cloud server that can be deleted from here. remove_machine takes it off ServerOS and leaves its server running.`);
        }
        const [server, manager] = linked;
        if (await ServerOperations.busy(machine)) {
            throw new ToolError('Something else is changing this server. Wait for it to finish.');
        }
        const moving = await MachineMoves.blocksRemoval(machine);
        if (moving !== null) throw new ToolError(`${moving} Nothing was changed.`);

        const integration = await server.related<Integration>('integration');
        const provider = integration.integrationProvider().name();
        const destinations = await BackupDestination.query().where('workspace_id', context.workspace.id).where('machine_id', machine.id).get();
        ServerWork.confirm(
            data,
            machine.name,
            'machine',
            `This deletes the server at ${provider} with everything on it, and removes the machine from ServerOS. This can’t be undone.` +
                (destinations.length === 0 ? '' : ` The backups other machines keep on it go too: ${destinations.map((destination) => `“${destination.name}”`).join(', ')}.`),
        );

        try {
            await manager.delete(integration, server.server_id);
        } catch (e) {
            if (!(e instanceof IntegrationFailed)) throw e;
            throw new ToolError(e.message + ' Nothing was removed.');
        }

        const deleted = { id: machine.id, name: machine.name };
        await context.record('machine.server_delete', machine.name, null, { provider, kept: false });
        await server.delete();
        await machine.delete();

        return {
            deleted,
            server: { id: server.server_id, account: server.integration_id, provider },
            note: `Deleted ${deleted.name} and its server at ${provider}.`,
        };
    }
}
