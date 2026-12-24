/**
 * App\Mcp\Tools\Machine\SaveMachinePolicy (app/Mcp/Tools/Machine/SaveMachinePolicy.php): what
 * create_machine_policy and update_machine_policy share.
 */
import { Rule } from '@/server/laravel/validation';
import { MachinePolicy } from '@/server/models/MachinePolicy';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { MachineMetadata } from '@/server/support/Machines/MachineMetadata';
import { MachinePolicies, type PolicyRule } from '@/server/support/Machines/MachinePolicies';
import { Tags } from '@/server/support/Tags/Tags';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool, type ToolResult } from '../../Tool';
import { ToolError } from '../../ToolError';
import { MachinePolicyRefs } from './MachinePolicyRefs';
import { ServerWork } from './ServerWork';

export abstract class SaveMachinePolicy extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Machine\\SaveMachinePolicy';

    protected creating = false;

    name(): string {
        return this.creating ? 'create_machine_policy' : 'update_machine_policy';
    }

    title(): string {
        return this.creating ? 'Create a machine policy' : 'Change a machine policy';
    }

    description(): string {
        const what =
            'discovery (true: the daemon finds running services on its own), logs (true: service logs are sent), logIpMasking (off, partial: the last part of each IP removed, or hash: each IP swapped for a code), securityWatch (true: SSH settings and failed sign-ins are read), errorReports (true: the daemon sends its crash and error reports to ServerOS, scrubbed of secrets, hostnames and IPs), statusPageNewServices (true: a machine’s new status page shows services as they’re found), dockerCleanup (true: people may remove unused Docker images, volumes and build cache from the machine’s page; false: that’s refused on every machine that follows it, for machines that keep images no container uses), updates (automatic; approve: each daemon update waits for someone to install it; or pinned, with pinnedVersion, to stay on one release), and appliesTo: rules picking machines by their details, a list like [{"field": "tier", "value": "performance"}] with field provider, region, tier or tag (value: the tag’s id or name; a machine with any of them follows the policy unless it picked one itself; not on the default), and position: when a machine matches more than one policy, it follows the one with the lowest position.';

        return this.creating
            ? 'Creates a machine policy: a name (up to 60 characters) and any of ' + what + ' What you leave out starts as the workspace’s default policy has it. Give it to machines with add_machine or update_machine, or by its rules. Returns the policy.'
            : 'Changes a machine policy (by id, name or "default"): its name and any of ' + what + ' What you leave out stays as it is. The change is sent to every machine that follows it (machines that are offline get it when they reconnect). Returns the policy and how many machines follow it.';
    }

    override inputSchema(): JsonSchema {
        const properties: Record<string, JsonSchema> = {
            name: Schema.string('The policy’s name.', null, 60),
            discovery: Schema.boolean('Find running services on its own.'),
            logs: Schema.boolean('Send service logs.'),
            logIpMasking: Schema.string('How IP addresses in log lines are masked before they leave the machine.', [...MachinePolicy.MASKING]),
            securityWatch: Schema.boolean('Read SSH settings, failed sign-ins and whether security updates are on.'),
            errorReports: Schema.boolean('Send the daemon’s crash and error reports to ServerOS, scrubbed of secrets, hostnames and IPs.'),
            statusPageNewServices: Schema.boolean('A new status page for a machine shows its services as they’re found.'),
            dockerCleanup: Schema.boolean('Allow Docker clean-up on its machines. Off keeps images, volumes and build cache no container uses.'),
            updates: Schema.string('automatic; approve to wait for someone to install each daemon update; pinned to stay on pinnedVersion.', [...MachinePolicy.UPDATES]),
            pinnedVersion: Schema.string('With updates pinned: the release to stay on, like v0.1.1-pre.24.', null, 40),
            appliesTo: Schema.array(
                Schema.object(
                    {
                        field: Schema.string('provider, region, tier or tag.', null, 50),
                        value: Schema.string('The value, any case; for tag, the tag’s id or name.', null, 100),
                    },
                    ['field', 'value'],
                ),
                'Rules: machines with any of these details follow it. An empty list removes them.',
                20,
            ),
            position: Schema.integer('Where it comes when a machine matches more than one policy: lower comes first.', 0, 10000),
        };

        return this.creating ? Schema.object(properties, ['name']) : Schema.object({ policy: Schema.string('The policy: its id, name or "default".', null, 60), ...properties }, ['policy']);
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    override idempotent(): boolean {
        return !this.creating;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<ToolResult> {
        const workspace = context.workspace;
        let policy = this.creating ? null : await MachinePolicyRefs.find(context, args.policy ?? '');
        const unique = Rule.unique('machine_policies', 'name').where('workspace_id', workspace.id);
        if (policy !== null) unique.ignore(policy.id);
        const data = await this.validate(
            ServerWork.trimmed(args, 'name'),
            {
                name: [this.creating ? 'required' : 'sometimes', 'string', 'max:60', unique],
                discovery: ['sometimes', 'boolean'],
                logs: ['sometimes', 'boolean'],
                logIpMasking: ['sometimes', Rule.in([...MachinePolicy.MASKING])],
                securityWatch: ['sometimes', 'boolean'],
                errorReports: ['sometimes', 'boolean'],
                statusPageNewServices: ['sometimes', 'boolean'],
                dockerCleanup: ['sometimes', 'boolean'],
                updates: ['sometimes', Rule.in([...MachinePolicy.UPDATES])],
                pinnedVersion: ['sometimes', 'nullable', 'string', Rule.exists('daemon_releases', 'version').where('channel', 'stable')],
                appliesTo: ['sometimes', 'nullable', 'array', 'max:20'],
                'appliesTo.*.field': [
                    'required',
                    'string',
                    (_attribute: string, value: unknown, fail: (message: string) => unknown) => {
                        if (!MachineMetadata.validField(String(value ?? '')) && !String(value ?? '').startsWith('label:')) fail('Fields are provider, region, tier or tag.');
                    },
                ],
                'appliesTo.*.value': ['required', 'string', 'max:' + MachineMetadata.MAX_VALUE],
                position: ['sometimes', 'integer', 'min:0', 'max:10000'],
            },
            { 'name.unique': 'There’s already a policy with that name.', 'pinnedVersion.exists': 'That isn’t a released version.' },
        );

        const given: Record<string, unknown> = {
            name: data.name !== undefined && data.name !== null ? String(data.name).trim() : null,
            discovery: data.discovery ?? null,
            logs: data.logs ?? null,
            log_ip_masking: data.logIpMasking ?? null,
            security_watch: data.securityWatch ?? null,
            error_reports: data.errorReports ?? null,
            status_page_new: data.statusPageNewServices ?? null,
            docker_cleanup: data.dockerCleanup ?? null,
            updates: data.updates ?? null,
            pinned_version: data.pinnedVersion ?? null,
            position: data.position ?? null,
        };
        const settings: Record<string, unknown> = Object.fromEntries(Object.entries(given).filter(([, value]) => value !== null && value !== undefined));
        if (Object.hasOwn(data, 'appliesTo')) {
            if (policy?.is_default) {
                throw new ToolError('The default policy catches every machine nothing else picks, so it has no rules.');
            }
            const rules: { field: unknown; value: unknown }[] = [];
            for (const raw of (data.appliesTo ?? []) as { field: string; value: string }[]) {
                // label:<name> = value is the tag name:value, from before labels were tags.
                rules.push(
                    raw.field.startsWith('label:')
                        ? { field: 'tag', value: String((await Tags.findOrCreate(workspace, raw.field.slice(6) + ':' + String(raw.value).trim(), 'appliesTo')).id) }
                        : raw,
                );
            }
            const cleaned: PolicyRule[] = await MachinePolicies.rules(workspace, rules);
            settings.applies_to = cleaned.length === 0 ? null : cleaned;
        }
        const updates = settings.updates ?? policy?.updates ?? 'automatic';
        if (updates === 'pinned' && (settings.pinned_version ?? policy?.pinned_version ?? null) === null) {
            throw new ToolError('Pinned updates need pinnedVersion: the release to stay on.');
        }
        if (settings.updates !== undefined && updates !== 'pinned') {
            settings.pinned_version = null;
        }

        const machineIds = async () => (await workspace.machines().pluck<number>('id')).map(Number);
        if (this.creating) {
            const created = await MachinePolicies.whileChanging(workspace, await machineIds(), async () =>
                workspace.machinePolicies().create({
                    ...(await MachinePolicies.defaultFor(workspace)).settings(),
                    position: Math.trunc(Number((await workspace.machinePolicies().max('position')) ?? 0)) + 1,
                    ...settings,
                }),
            );
            await context.record('machine_policy.create', created.name);

            return { policy: await MachinePolicyRefs.present(created, 0), url: context.url('/settings/machine-policies') };
        }

        policy = policy!;
        if (Object.keys(settings).length === 0) {
            throw new ToolError('Give a name or a setting to change.');
        }
        policy.fill(settings);
        if (!policy.isDirty()) {
            AuditContext.nothingChanged();

            return {
                policy: await MachinePolicyRefs.present(policy, await (await MachinePolicies.following(policy)).count()),
                note: 'Nothing to change: it already had those settings.',
            };
        }
        const settingsChanged = policy.isDirty(['discovery', 'logs', 'log_ip_masking', 'security_watch', 'error_reports', 'updates', 'pinned_version']);
        const saving = policy;
        await MachinePolicies.whileChanging(workspace, await machineIds(), () => saving.save());
        const machines = (await (await MachinePolicies.following(policy)).pluck<number>('id')).map(Number);
        if (settingsChanged) {
            await MachinePolicies.push(machines);
        }
        await context.record('machine_policy.update', policy.name, null, { machines: machines.length });

        return {
            policy: await MachinePolicyRefs.present(policy, machines.length),
            note: machines.length === 0 || !settingsChanged ? null : 'Sent to the machines that follow it. Offline ones get it when they reconnect.',
        };
    }
}
