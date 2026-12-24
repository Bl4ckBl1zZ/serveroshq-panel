/** App\Mcp\Tools\Machine\CloudAccounts (app/Mcp/Tools/Machine/CloudAccounts.php): the cloud accounts the tools can make servers in. */
import type { Integration } from '@/server/models/Integration';
import { Capability } from '@/server/support/Integrations/Capability';
import '@/server/support/Integrations/IntegrationProviders';
import { CloudServers } from '@/server/support/Integrations/Servers/CloudServers';
import { ServerRules } from '@/server/support/Integrations/Servers/ServerRules';
import type { McpContext } from '../../McpContext';
import { ToolError } from '../../ToolError';

export const CloudAccounts = {
    /** The accounts whose servers are made from the provider's own types. */
    async all(context: McpContext): Promise<Integration[]> {
        const accounts = await context.workspace.integrations().orderBy('id').get();

        return accounts.filter(
            (account) => account.integrationProvider().can(Capability.CreateServers) && CloudServers.manager(account)?.rules().sizing === ServerRules.SIZING_TYPES,
        );
    },

    async find(context: McpContext, given: unknown): Promise<Integration> {
        const reference = String(given ?? '').trim();
        const accounts = await CloudAccounts.all(context);
        const found = accounts.find((account) => String(account.id) === reference);
        if (found !== undefined) return found;

        const matches = accounts.filter((account) => account.label.toLowerCase() === reference.toLowerCase());
        if (matches.length > 1) {
            throw new ToolError(`Several cloud accounts are called “${reference}”: ${matches.map((account) => `#${account.id}`).join(', ')}. Use the id.`);
        }
        if (matches.length === 1) return matches[0];

        throw new ToolError(`No cloud account “${reference}” in ${context.workspace.name} that can make servers. list_cloud_accounts shows them.`);
    },
};
