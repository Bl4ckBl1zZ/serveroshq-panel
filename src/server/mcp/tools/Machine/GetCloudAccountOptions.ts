/** App\Mcp\Tools\Machine\GetCloudAccountOptions (app/Mcp/Tools/Machine/GetCloudAccountOptions.php). */
import { WorkspacePermission } from '@/server/enums/WorkspacePermission';
import { IntegrationFailed } from '@/server/support/Integrations/IntegrationFailed';
import { CloudServers } from '@/server/support/Integrations/Servers/CloudServers';
import type { ServerPlans } from '@/server/support/Integrations/Servers/ServerPlans';
import type { ServerType } from '@/server/support/Integrations/Servers/ServerType';
import { CloudAccounts } from './CloudAccounts';
import { ServerWork } from './ServerWork';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { Tool, type ToolResult } from '../../Tool';
import { ToolError } from '../../ToolError';

function typeView(type: ServerType, currency: string): Record<string, unknown> {
    const prices = Object.entries(type.prices)
        .filter(([location]) => type.locations.includes(location))
        .map(([location, price]) => [location, { ...price, currency }] as const);

    return {
        id: type.name,
        name: type.label,
        cpus: type.cores,
        memoryMb: Math.round(type.memoryGb * 1024),
        diskGb: type.diskGb,
        architecture: type.architecture,
        price: prices.map(([, price]) => price).sort((a, b) => a.monthly - b.monthly)[0] ?? null,
        prices: Object.fromEntries(prices),
        locations: type.locations,
    };
}

export class GetCloudAccountOptions extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Machine\\GetCloudAccountOptions';

    name(): string {
        return 'get_cloud_account_options';
    }

    title(): string {
        return 'See what a cloud account can make';
    }

    description(): string {
        return 'Says what create_cloud_server can make in a cloud account, as the provider has it now: locations, types, images (systems) and the SSH keys kept at the provider. A type lists the locations it can be made in, with prices by location (price is the lowest of them). A type and an image must have the same architecture.';
    }

    override inputSchema(): JsonSchema {
        return Schema.object({ account: GetCloudAccountOptions.accountSchema() }, ['account']);
    }

    static accountSchema(): JsonSchema {
        return Schema.string('The cloud account: its id or name, from list_cloud_accounts.', null, 120);
    }

    override permission(): WorkspacePermission {
        return WorkspacePermission.ManageMachines;
    }

    override openWorld(): boolean {
        return true;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<ToolResult> {
        const data = await this.validate(args, { account: ['required', ServerWork.reference()] });
        await ServerWork.throttle(context, 'cloud-options', 30);
        const account = await CloudAccounts.find(context, data.account);
        const manager = CloudServers.manager(account);
        if (manager === null) throw new ToolError('This account can’t make servers.');

        let plans: ServerPlans;
        try {
            plans = await manager.plans(account);
        } catch (e) {
            if (!(e instanceof IntegrationFailed)) throw e;
            throw new ToolError(e.message);
        }

        return {
            locations: plans.locations.map((location) => ({ id: location.name, name: location.city, country: location.country })),
            types: plans.types.map((type) => typeView(type, plans.currency)),
            images: plans.images.map((image) => ({ id: image.id, name: image.label, architecture: image.architecture })),
            sshKeys: plans.keys.map((key) => ({ id: key.id, name: key.name })),
        };
    }
}
