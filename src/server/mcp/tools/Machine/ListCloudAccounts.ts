/** App\Mcp\Tools\Machine\ListCloudAccounts (app/Mcp/Tools/Machine/ListCloudAccounts.php). */
import { WorkspacePermission } from '@/server/enums/WorkspacePermission';
import { CloudAccounts } from './CloudAccounts';
import type { McpContext } from '../../McpContext';
import { Tool, type ToolResult } from '../../Tool';

export class ListCloudAccounts extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Machine\\ListCloudAccounts';

    name(): string {
        return 'list_cloud_accounts';
    }

    title(): string {
        return 'List cloud accounts';
    }

    description(): string {
        return 'Lists the workspace’s connected cloud accounts that create_cloud_server can make servers in, like a Hetzner Cloud project. Each has its id, provider, name and status (connected, or failing when the provider refused its sign-in the last time it was checked). Accounts whose servers are sized by hand (Proxmox VE) aren’t listed: make those in the dashboard. People connect accounts on the Integrations page.';
    }

    override permission(): WorkspacePermission {
        return WorkspacePermission.ManageMachines;
    }

    async handle(context: McpContext): Promise<ToolResult> {
        return {
            accounts: (await CloudAccounts.all(context)).map((account) => ({
                id: account.id,
                provider: account.provider,
                name: account.label,
                status: account.status,
            })),
            url: context.url('/integrations'),
        };
    }
}
