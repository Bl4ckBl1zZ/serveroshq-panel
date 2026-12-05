/** App\Mcp\Tools\Machine\AddMachine (app/Mcp/Tools/Machine/AddMachine.php). */
import { CreateJoinCommand, type JoinCommand } from '@/server/actions/Machines/CreateJoinCommand';
import { transaction } from '@/server/db';
import { config } from '@/server/laravel/config';
import { __ } from '@/server/laravel/translator';
import type { MachinePolicy } from '@/server/models/MachinePolicy';
import type { Tag } from '@/server/models/Tag';
import type { Workspace } from '@/server/models/Workspace';
import { Edition } from '@/server/support/Edition';
import { MachinePolicies, type PolicyRule } from '@/server/support/Machines/MachinePolicies';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { Tags } from '@/server/support/Tags/Tags';
import { ToolError } from '../../ToolError';
import { MachineGroups } from './MachineGroups';
import { MachinePolicyRefs } from './MachinePolicyRefs';
import { ServerWork } from './ServerWork';
import type { McpContext } from '../../McpContext';
import type { JsonSchema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool, type ToolResult } from '../../Tool';

const EXPIRES_MINUTES = 15;
const MAX_EXPIRES_MINUTES = 1440;
const filled = (v: unknown): boolean => v !== null && v !== undefined && !(typeof v === 'string' && v.trim() === '') && !(Array.isArray(v) && v.length === 0);

/** MachineLimitReached::selfHostedMessage(). */
function selfHostedMessage(workspace: Workspace): string | null {
    if (!Edition.selfHosted()) return null;

    return __('This install allows :count machines per workspace. Remove one, or ask whoever runs this install to raise SERVEROS_SELF_HOSTED_MACHINES.', {
        count: String(Math.trunc(workspace.machineLimit() ?? 0)),
    });
}

export class AddMachine extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Machine\\AddMachine';
    static override notAudited: string | null = "Only makes a join command; the machine joining is recorded when it enrols, credited to whoever made the command";

    name(): string {
        return "add_machine";
    }

    title(): string {
        return "Connect a new machine";
    }

    description(): string {
        return (
            "Starts connecting a new machine (Linux, with root access) to this workspace. Returns a one-line install command to run on that machine as root: it installs the ServerOS daemon, which enrols the machine here. The command works once, within 15 minutes (or expiresInMinutes, up to 1440, for a server that is still being provisioned), and holds a secret: give it to the person to run (or run it there only if they ask you to), and don’t store or share it elsewhere. Give policy (a machine policy’s id or name, from list_machine_policies) to choose what the machine collects and sends from its first start: whether services are discovered, logs are sent, IPs are masked and the daemon updates itself. Without one it follows the first policy whose rules match it, else the workspace’s default. Give tags (ids or names; names that aren’t tags yet are made) to put them on it as it joins, and provider, region and tier; policies can apply by those. Then call get_machine_connection_status with the enrolmentId to see it arrive (waiting → enrolled → connected → discovered). Refused when the workspace has reached its plan’s machine limit (machines waiting to connect count, until their command expires). Also returns the bare token, for provisioning scripts that run the installer themselves: curl -fsSL " +
            String(config('daemon.install_url') ?? '') +
            " | sudo bash -s -- --token=TOKEN."
        );
    }

    override inputSchema(): JsonSchema {
        return {"type": "object", "properties": {"expiresInMinutes": {"type": "integer", "description": "How long the command works for, in minutes: 15 by default, up to 1440 (a day). Until it’s used or expires, it holds one of the plan’s machine places.", "minimum": 1, "maximum": 1440}, "policy": {"type": "string", "description": "The machine policy it follows: an id or name from list_machine_policies, or \"default\". Leave it out to follow the first policy whose rules match it, else the workspace’s default.", "maxLength": 60}, "tags": {"type": "array", "items": {"type": "string", "description": "A tag: its id or name.", "maxLength": 100}, "description": "Tags to put on it as it joins.", "maxItems": 30}, "group": {"type": "string", "description": "Deprecated, use tags: a tag to put on it as it joins.", "maxLength": 60}, "provider": {"type": "string", "description": "Its provider, as you call it (detection fills it in when left out).", "maxLength": 60}, "region": {"type": "string", "description": "Its region, like lon1 or eu-west.", "maxLength": 60}, "tier": {"type": "string", "description": "Its tier, like performance or budget.", "maxLength": 60}, "labels": {"type": "object", "description": "Deprecated, use tags: {\"customer\": \"acme\"} puts the tag customer:acme on it.", "additionalProperties": {"type": ["string", "null"]}}}, "additionalProperties": false} as JsonSchema;
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<ToolResult> {
        const data = await this.validate(args, {
            expiresInMinutes: ['sometimes', 'integer', 'min:1', 'max:' + MAX_EXPIRES_MINUTES],
            policy: ['sometimes', 'nullable'],
            tags: ['sometimes', 'array', 'list', 'max:30'],
            group: ['sometimes', 'nullable'],
            provider: ['sometimes', 'nullable', 'string', 'max:60'],
            region: ['sometimes', 'nullable', 'string', 'max:60'],
            tier: ['sometimes', 'nullable', 'string', 'max:60'],
            labels: ['sometimes', 'nullable', 'array'],
        });
        const metadata: { provider?: string; region?: string; tier?: string } = {};
        for (const field of ['provider', 'region', 'tier'] as const) {
            const value = String(data[field] ?? '').trim();
            if (value !== '') metadata[field] = value;
        }
        const workspace = context.workspace;
        const names: unknown[] = [...((data.tags as unknown[] | undefined) ?? [])];
        if (filled(data.group)) {
            names.push((await MachineGroups.find(context, data.group)).id);
        }
        const labels = data.labels !== null && typeof data.labels === 'object' ? (data.labels as Record<string, unknown>) : {};
        for (const [key, value] of Object.entries(labels)) {
            if (String(value ?? '').trim() !== '') names.push(String(key).trim() + ':' + String(value).trim());
        }
        const minutes = Math.trunc(Number(data.expiresInMinutes ?? EXPIRES_MINUTES));
        await ServerWork.throttle(context, 'connect', 10);

        const policy = filled(data.policy) ? await MachinePolicyRefs.find(context, data.policy) : null;

        // One transaction, so a refused command leaves none of the new tags behind.
        let tags: Tag[];
        let created: JoinCommand;
        try {
            [tags, created] = await transaction(async (): Promise<[Tag[], JoinCommand]> => {
                const resolved = await Tags.resolve(workspace, names, true);
                const command = await CreateJoinCommand.make().create(workspace, context.user, { minutes, policy, tags: resolved, metadata });
                if (command === null) {
                    throw new ToolError(
                        selfHostedMessage(workspace) ??
                            'This workspace has reached its machine limit.' +
                                (workspace.machineLimit() === 0 ? ' It has no plan: choose one in Billing to connect machines.' : ' Remove a machine, or move to a bigger plan in Billing.'),
                    );
                }
                return [resolved, command];
            });
        } catch (e) {
            if (!(e instanceof RuntimeException)) throw e;
            throw new ToolError(e.message);
        }

        const tagIds = tags.map((tag) => tag.id);
        const ruled = (await MachinePolicies.ruled(workspace.id)).find((p: MachinePolicy) =>
            ((p.applies_to ?? []) as PolicyRule[]).some((rule) => rule.field === 'tag' && tagIds.includes(Math.trunc(Number(rule.value)))),
        );
        const follows = policy ?? ruled ?? (await MachinePolicies.defaultFor(workspace));

        return {
            command: created.command,
            token: created.token,
            expiresAt: created.enrolment.expires_at!.toIso8601String(),
            enrolmentId: created.enrolment.id,
            policy: await MachinePolicyRefs.present(follows),
            tags: tags.map((tag) => tag.name),
            details: Object.keys(metadata).length === 0 ? null : metadata,
            next: 'Run the command on the new machine as root. Then call get_machine_connection_status with this enrolmentId.',
        };
    }
}
