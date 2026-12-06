/** App\Mcp\Tools\Machine\UpdateMachine (app/Mcp/Tools/Machine/UpdateMachine.php). */
import { MachineEnvironment } from '@/server/enums/MachineEnvironment';
import { Rule } from '@/server/laravel/validation';
import type { MachinePolicy } from '@/server/models/MachinePolicy';
import type { Tag } from '@/server/models/Tag';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { MachineMetadata } from '@/server/support/Machines/MachineMetadata';
import { MachineName } from '@/server/support/Machines/MachineName';
import { MachinePolicies } from '@/server/support/Machines/MachinePolicies';
import { Tags } from '@/server/support/Tags/Tags';
import { ToolError } from '../../ToolError';
import { MachinePolicyRefs } from './MachinePolicyRefs';
import { MachineView } from './MachineView';
import { ServerWork } from './ServerWork';
import type { McpContext } from '../../McpContext';
import type { JsonSchema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool, type ToolResult } from '../../Tool';

const isSet = (data: Record<string, unknown>, key: string): boolean => data[key] !== undefined && data[key] !== null;

export class UpdateMachine extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Machine\\UpdateMachine';

    name(): string {
        return "update_machine";
    }

    title(): string {
        return "Rename a machine or change its environment";
    }

    description(): string {
        return "Renames a machine, changes its environment (production, staging or development) and/or the machine policy it follows, like its settings page. What you leave out stays as it is. A name or environment only changes how ServerOS shows the machine (its hostname stays). A policy (an id or name from list_machine_policies, or \"inherit\" to follow the first policy whose rules match it, else the workspace’s default) is sent to the machine’s daemon: what it discovers, whether it sends logs and how IPs are masked, and how it updates. tags sets exactly its tags; add_tags and remove_tags change them a few at a time (policies with tag rules follow at once). Returns the machine and what changed; each change is noted in the activity log.";
    }

    override inputSchema(): JsonSchema {
        return {"type": "object", "properties": {"machine": {"type": "string", "description": "The machine: its id or its name (as list_machines shows).", "maxLength": 120}, "name": {"type": "string", "description": "The new name (up to 255 characters).", "maxLength": 255}, "environment": {"type": "string", "description": "The new environment.", "enum": ["production", "staging", "development"]}, "policy": {"type": "string", "description": "The machine policy it follows: an id or name from list_machine_policies, or \"inherit\" to follow the first policy whose rules match it, else the default.", "maxLength": 60}, "provider": {"type": "string", "description": "Its provider. Empty: back to what detection says.", "maxLength": 60}, "region": {"type": "string", "description": "Its region. Empty: back to what detection says.", "maxLength": 60}, "tier": {"type": "string", "description": "Its tier. Empty: none.", "maxLength": 60}, "tags": {"type": "array", "items": {"type": "string", "description": "A tag: its id or name.", "maxLength": 100}, "description": "Exactly the tags it should have (names that aren’t tags yet are made; an empty list takes them all off).", "maxItems": 30}, "add_tags": {"type": "array", "items": {"type": "string", "description": "A tag: its id or name.", "maxLength": 100}, "description": "Tags to put on it; a scoped tag (team:infra) takes the place of one in the same scope.", "maxItems": 30}, "remove_tags": {"type": "array", "items": {"type": "string", "description": "A tag: its id or name.", "maxLength": 100}, "description": "Tags to take off it.", "maxItems": 30}, "labels": {"type": "object", "description": "Deprecated, use add_tags: {\"customer\": \"acme\"} puts the tag customer:acme on it; a null or empty value takes any customer: tag off.", "additionalProperties": {"type": ["string", "null"]}}}, "additionalProperties": false, "required": ["machine"]} as JsonSchema;
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    override idempotent(): boolean {
        return true;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<ToolResult> {
        const data = await this.validate(ServerWork.trimmed(args, 'name'), {
            machine: ['required', ServerWork.reference()],
            name: ['sometimes', 'required', 'string', 'max:255', MachineName.rule()],
            environment: ['sometimes', 'required', Rule.enum(MachineEnvironment)],
            policy: ['sometimes', 'required'],
            provider: ['sometimes', 'nullable', 'string', 'max:60'],
            region: ['sometimes', 'nullable', 'string', 'max:60'],
            tier: ['sometimes', 'nullable', 'string', 'max:60'],
            tags: ['sometimes', 'array', 'list', 'max:30'],
            add_tags: ['sometimes', 'array', 'list', 'max:30'],
            remove_tags: ['sometimes', 'array', 'list', 'max:30'],
            labels: ['sometimes', 'array'],
        });
        const metadata: Partial<Record<'provider' | 'region' | 'tier', string | null>> = {};
        for (const field of ['provider', 'region', 'tier'] as const) {
            if (Object.hasOwn(data, field)) metadata[field] = data[field] === null || data[field] === undefined ? null : String(data[field]);
        }
        const hasMetadata = Object.keys(metadata).length > 0;
        const tagging = ['tags', 'add_tags', 'remove_tags', 'labels'].some((key) => Object.hasOwn(data, key));
        if (!isSet(data, 'name') && !isSet(data, 'environment') && !isSet(data, 'policy') && !hasMetadata && !tagging) {
            throw new ToolError('Give a new name, environment, policy, details or tags.');
        }

        const machine = await context.machine(data.machine);
        const workspace = context.workspace;
        const policyId = !isSet(data, 'policy') || String(data.policy).trim().toLowerCase() === 'inherit' ? null : (await MachinePolicyRefs.find(context, data.policy)).id;
        const set = Object.hasOwn(data, 'tags') ? await Tags.resolve(workspace, (data.tags as unknown[]) ?? [], true) : null;
        const add: Tag[] = await Tags.resolve(workspace, (data.add_tags as unknown[] | undefined) ?? [], true);
        let remove: Tag[] = await Tags.resolve(workspace, (data.remove_tags as unknown[] | undefined) ?? []);
        const labels = (data.labels ?? {}) as Record<string, unknown> | unknown[];
        for (const [key, raw] of Object.entries(labels)) {
            const value = String(raw ?? '').trim();
            if (value !== '') {
                add.push(await Tags.findOrCreate(workspace, String(key).trim() + ':' + value));
            } else {
                const scoped = (await machine.related<Tag[]>('tags')).filter((tag) => String(tag.scope() ?? '').toLowerCase() === String(key).trim().toLowerCase());
                remove = [...remove, ...scoped];
            }
        }
        let policyBefore: MachinePolicy | null = isSet(data, 'policy') ? await MachinePolicies.for(machine) : null;
        if (isSet(data, 'policy')) {
            machine.forceFill({ machine_policy_id: policyId });
        }
        machine.forceFill({
            name: isSet(data, 'name') ? String(data.name).trim() : machine.name,
            environment: isSet(data, 'environment') ? MachineEnvironment.from(data.environment) : machine.environment,
        });

        const changed: Record<string, Record<string, unknown> | string[]> = {};
        if (machine.isDirty('name')) {
            changed.name = { from: machine.getOriginal('name'), to: machine.name };
            await context.record('machine.rename', machine.name, machine, { from: machine.getOriginal('name') });
        }
        if (machine.isDirty('environment')) {
            changed.environment = { from: machine.getOriginal('environment') ?? null, to: machine.environment };
            await context.record('machine.environment', machine.name, machine, { to: machine.environment });
        }
        policyBefore ??= !hasMetadata && !tagging ? null : await MachinePolicies.for(machine);
        const fields = MachineMetadata.apply(machine, metadata);
        if (fields.length > 0) {
            changed.details = [...fields];
            await context.record('machine.metadata', machine.name, machine, { fields: [...fields] });
        }
        await machine.save();
        if (tagging) {
            const before = await machine.tags().pluck<string>('name');
            if ((await Tags.change(workspace, 'machine', [machine.id], set, add, remove)) > 0) {
                machine.unsetRelation('tags');
                changed.tags = { from: before, to: await machine.tags().pluck<string>('name') };
                fields.push('tags');
                await context.record('tags.assign', null, null, { type: 'machine', count: 1 });
            }
        }
        if (policyBefore !== null && (machine.wasChanged('machine_policy_id') || fields.length > 0)) {
            machine.unsetRelation('policy');
            const policyAfter = await MachinePolicies.for(machine);
            if (machine.wasChanged('machine_policy_id') || policyAfter.id !== policyBefore.id) {
                changed.policy = { from: policyBefore.name, to: policyAfter.name };
                await context.record('machine.policy', machine.name, machine, { from: policyBefore.name, to: policyAfter.name });
            }
            if (policyAfter.id !== policyBefore.id) {
                (changed.policy as Record<string, unknown>).sentToMachine = await MachinePolicies.sync(machine);
            }
        }
        const nothing = Object.keys(changed).length === 0;
        if (nothing) {
            AuditContext.nothingChanged();
        }

        return {
            changed: nothing ? null : changed,
            note: nothing ? 'Nothing to change: it already had that name, environment and policy.' : null,
            machine: await MachineView.row(machine.unsetRelation('tags'), context),
        };
    }
}
