/** App\Mcp\Tools\Machine\CreateCloudServer (app/Mcp/Tools/Machine/CreateCloudServer.php). */
import { ValidationException } from '@/server/laravel/validation';
import type { IntegrationOperation } from '@/server/models/IntegrationOperation';
import { extensions } from '@/server/support/Extensions/Extensions';
import { IntegrationFailed } from '@/server/support/Integrations/IntegrationFailed';
import { CloudServers } from '@/server/support/Integrations/Servers/CloudServers';
import { NewServer } from '@/server/support/Integrations/Servers/NewServer';
import { ServerOperations } from '@/server/support/Integrations/Servers/ServerOperations';
import type { ServerPlans } from '@/server/support/Integrations/Servers/ServerPlans';
import { Tags } from '@/server/support/Tags/Tags';
import { CloudAccounts } from './CloudAccounts';
import { CloudServerView } from './CloudServerView';
import { GetCloudAccountOptions } from './GetCloudAccountOptions';
import { MachinePolicyRefs } from './MachinePolicyRefs';
import { ServerWork } from './ServerWork';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool, type ToolResult } from '../../Tool';
import { ToolError } from '../../ToolError';

async function setupScript(setup: { profile: string; values?: Record<string, unknown> }): Promise<string> {
    const profile = extensions().setupProfiles().get(setup.profile);
    if (profile === undefined) throw new ToolError(`There’s no setup profile “${setup.profile}” here. list_setup_profiles shows them.`);

    return profile.script(setup.values ?? {});
}

export class CreateCloudServer extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Machine\\CreateCloudServer';

    name(): string {
        return 'create_cloud_server';
    }

    title(): string {
        return 'Make a cloud server';
    }

    override callTitle(args: Record<string, unknown>): string {
        return typeof args.name === 'string' ? `Make the cloud server ${args.name}` : this.title();
    }

    description(): string {
        return (
            'Makes a server in a connected cloud account and connects it to this workspace as a machine. The provider bills the account’s owner for it until it’s deleted (delete_cloud_server), so say what it costs and get the person’s go-ahead first. Pick account from list_cloud_accounts, and location, type, image and sshKeys (ids) from get_cloud_account_options. ' +
            'It starts with Docker and ServerOS installed. Tags (names that aren’t tags yet are made) and policy (from list_machine_policies) apply as it joins. setup runs one of list_setup_profiles as root after the ServerOS install, with its values: they’re sent to the server and never kept here. ' +
            'Refused when the workspace has reached its machine limit. Returns the operation: follow it with get_cloud_server_operation until its state is done or failed. Done means the machine has joined; a setup profile may still be running on it.'
        );
    }

    override inputSchema(): JsonSchema {
        return Schema.object(
            {
                account: GetCloudAccountOptions.accountSchema(),
                name: Schema.string('The server’s name and hostname: letters, numbers and dashes, like web-3.', null, 63),
                location: Schema.string('A location’s id, like fsn1.', null, 40),
                type: Schema.string('A type’s id, like cx22. It has to be one that can be made in the location.', null, 40),
                image: Schema.string('An image’s id, like ubuntu-24.04, with the type’s architecture.', null, 80),
                sshKeys: Schema.array(Schema.string('An SSH key’s id.', null, 200), 'SSH keys kept at the provider to let in.', 20),
                tags: Schema.array(Schema.string('A tag: its id or name.', null, 100), 'Tags to put on the machine as it joins.', 30),
                policy: Schema.string(
                    'The machine policy it follows: an id or name from list_machine_policies, or "default". Leave it out to follow the first policy whose rules match it, else the workspace’s default.',
                    null,
                    60,
                ),
                setup: {
                    ...Schema.object(
                        {
                            profile: Schema.string('The profile’s key.', null, 40),
                            values: { type: 'object', description: 'The profile’s fields, by name. Kept out of logs.', additionalProperties: { type: 'string' } },
                        },
                        ['profile'],
                    ),
                    description: 'A setup profile from list_setup_profiles to run after the ServerOS install.',
                },
            },
            ['account', 'name', 'location', 'type', 'image'],
        );
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    override openWorld(): boolean {
        return true;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<ToolResult> {
        const data = await this.validate(
            ServerWork.trimmed(args, 'name'),
            {
                account: ['required', ServerWork.reference()],
                name: ['required', 'string', 'max:63', 'regex:' + NewServer.NAME],
                location: ['required', 'string', 'max:40'],
                type: ['required', 'string', 'max:40'],
                image: ['required', 'string', 'max:80'],
                sshKeys: ['sometimes', 'array', 'list', 'max:20'],
                'sshKeys.*': ['string', 'max:200'],
                tags: ['sometimes', 'array', 'list', 'max:30'],
                policy: ['sometimes', 'nullable'],
                setup: ['sometimes', 'nullable', 'array:profile,values', 'required_array_keys:profile'],
                'setup.profile': ['string', 'max:40'],
                'setup.values': ['sometimes', 'array'],
            },
            { 'name.regex': 'The name takes letters, numbers and dashes, like web-3.' },
        );
        await ServerWork.throttle(context, 'cloud-server', 10);

        const account = await CloudAccounts.find(context, data.account);
        const manager = CloudServers.manager(account);
        if (manager === null) throw new ToolError('This account can’t make servers.');
        const given = (data.setup ?? null) as { profile: string; values?: Record<string, unknown> } | null;
        const setup = given === null ? null : await setupScript(given);
        const policy = String(data.policy ?? '').trim() === '' ? null : await MachinePolicyRefs.find(context, data.policy);
        const name = String(data.name).toLowerCase();
        const location = String(data.location);
        const type = String(data.type);
        const image = String(data.image);
        const keys = (data.sshKeys ?? []) as string[];

        let plans: ServerPlans;
        let operation: IntegrationOperation;
        try {
            plans = await manager.plans(account);
            const refusals = plans.refusals(location, type, image, keys);
            if (Object.keys(refusals).length > 0) {
                throw ValidationException.withMessages(refusals);
            }
            const tags = await Tags.resolve(context.workspace, (data.tags ?? []) as unknown[], true);
            operation = await ServerOperations.make().create(account, context.user, new NewServer({ name, location, type, image, keys }), { setup, policy, tags });
        } catch (e) {
            if (!(e instanceof IntegrationFailed)) throw e;
            throw new ToolError(e.message);
        }

        const meta: Record<string, string | null> = {
            provider: account.integrationProvider().name(),
            account: account.label,
            type: plans.type(type)?.label ?? null,
            location: plans.location(location)?.city ?? null,
            setup: given?.profile ?? null,
        };
        await context.record('machine.server_create', name, null, Object.fromEntries(Object.entries(meta).filter(([, value]) => value)));

        return {
            ...(await CloudServerView.operation(operation)),
            next: 'Call get_cloud_server_operation with this operation’s id until its state is done or failed.',
        };
    }
}
