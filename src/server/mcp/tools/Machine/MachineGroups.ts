/**
 * App\Mcp\Tools\Machine\MachineGroups (app/Mcp/Tools/Machine/MachineGroups.php): the old
 * machine group tools, kept working on tags.
 */
import { transaction } from '@/server/db';
import type { Machine } from '@/server/models/Machine';
import type { MachinePolicy } from '@/server/models/MachinePolicy';
import type { Tag } from '@/server/models/Tag';
import { MachinePolicies, type PolicyRule } from '@/server/support/Machines/MachinePolicies';
import { Tags } from '@/server/support/Tags/Tags';
import type { McpContext } from '../../McpContext';
import { Present } from '../../Present';
import { ToolError } from '../../ToolError';
import { MachinePolicyRefs } from './MachinePolicyRefs';

async function setPolicy(policies: MachinePolicy[], tag: Tag, policyId: number | null): Promise<void> {
    const rule: PolicyRule = { field: 'tag', value: String(tag.id) };
    for (const policy of policies) {
        const current = (policy.applies_to ?? []) as PolicyRule[];
        const rules = current.filter((r) => !(r.field === 'tag' && Math.trunc(Number(r.value)) === tag.id));
        if (policy.id === policyId && !policy.is_default) rules.push(rule);
        if (JSON.stringify(rules) !== JSON.stringify(current)) {
            await policy.forceFill({ applies_to: rules.length === 0 ? null : rules }).save();
        }
    }
}

export const MachineGroups = {
    phpClass: 'App\\Mcp\\Tools\\Machine\\MachineGroups',

    DEPRECATED: 'Deprecated: machine groups are tags now, use the tag tools (list_tags, tag_resources). ',

    async find(context: McpContext, given: unknown): Promise<Tag> {
        const reference = String(given ?? '').trim();
        if (reference === '') {
            throw new ToolError('Say which group: its id or name. list_tags shows them.');
        }

        const tag = await Tags.find(context.workspace, reference);
        if (tag === null) {
            throw new ToolError(`No machine group “${reference}” in ${context.workspace.name}. Groups are tags now: list_tags shows them.`);
        }
        return tag;
    },

    async machines(context: McpContext, references: unknown[]): Promise<Machine[]> {
        const out: Machine[] = [];
        for (const reference of references) {
            const machine = await context.machine(reference);
            if (!out.some((m) => m.id === machine.id)) out.push(machine);
        }
        return out;
    },

    /**
     * Gives the tag exactly these machines, and (unless policyId is false) makes the policy
     * with that id the one its machines follow.
     */
    async save(context: McpContext, tag: Tag, machineIds: number[], policyId: number | null | false = false): Promise<void> {
        const workspace = context.workspace;
        const members = (await tag.machines().pluck<number>('machines.id')).map(Number);
        const leaving = members.filter((id) => !machineIds.includes(id));
        const joining = machineIds.filter((id) => !members.includes(id));

        await MachinePolicies.whileChanging(workspace, [...members, ...machineIds], () =>
            transaction(async () => {
                if (leaving.length > 0) await Tags.change(workspace, 'machine', leaving, null, null, [tag]);
                if (joining.length > 0) await Tags.change(workspace, 'machine', joining, null, [tag]);
                if (policyId !== false) await setPolicy(await workspace.machinePolicies().get(), tag, policyId);
            }),
        );
    },

    async policy(context: McpContext, reference: unknown): Promise<number | null> {
        if (reference === null || reference === undefined || String(reference).trim().toLowerCase() === 'default') return null;

        return (await MachinePolicyRefs.find(context, reference)).id;
    },

    /** The policy with a rule for this tag, if one has it. */
    async policyOf(tag: Tag): Promise<MachinePolicy | null> {
        const ruled = await MachinePolicies.ruled(tag.workspace_id);
        return ruled.find((policy) => ((policy.applies_to ?? []) as PolicyRule[]).some((rule) => rule.field === 'tag' && Math.trunc(Number(rule.value)) === tag.id)) ?? null;
    },

    async present(tag: Tag, _context: McpContext): Promise<Record<string, unknown>> {
        const machines = await tag.machines().orderBy('name').get();

        return {
            id: tag.id,
            name: tag.name,
            policy: (await MachineGroups.policyOf(tag))?.name ?? 'default',
            machineCount: machines.length,
            machines: machines.map((machine: Machine) => ({ id: machine.id, name: machine.name, environment: machine.environment, status: Present.connection(machine) })),
        };
    },
};
