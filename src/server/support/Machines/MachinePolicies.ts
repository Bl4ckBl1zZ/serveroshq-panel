/**
 * App\Support\Machines\MachinePolicies (app/Support/Machines/MachinePolicies.php): which
 * policy a machine follows (its own, else the first whose rules match, else the default),
 * and sending it to the machine when that changes.
 *
 *   const policy = await MachinePolicies.for(machine);
 *   await MachinePolicies.whileChanging(workspace, [machine.id], () => tags.change(...));  // pushes what changed
 */
import { forgetScoped, scoped, setScoped } from '@/server/context';
import { transaction } from '@/server/db';
import { app } from '@/server/laravel/container';
import { __ } from '@/server/laravel/translator';
import { ValidationException } from '@/server/laravel/validation';
import { Machine } from '@/server/models/Machine';
import { MachinePolicy } from '@/server/models/MachinePolicy';
import { Workspace } from '@/server/models/Workspace';
import type { Builder } from '@/server/orm/Builder';
import { DaemonGatewayClient, RuntimeException } from '@/server/support/DaemonGatewayClient';
import { Tags } from '@/server/support/Tags/Tags';

export interface PolicyRule {
    field: string;
    value: string;
}

/**
 * Machines whose policy changed, while a change is being made (null when none is). A static
 * in PHP (one request per process); here it lives in the request's (or job's) scope.
 */
const CHANGING = 'machinePolicies.changing';
const changing = (): Set<number> | null => scoped<Set<number> | null>(CHANGING, null);

function workspaceIdOf(workspace: Workspace | number): number {
    return typeof workspace === 'number' ? workspace : workspace.id;
}

export const MachinePolicies = {
    KEEPS_DOCKER: 'This machine’s policy keeps its Docker images, so clean-up is off.',

    async defaultFor(workspace: Workspace): Promise<MachinePolicy> {
        const policy = await workspace.machinePolicies().where('is_default', true).orderBy('id').first();
        if (policy !== null) {
            return policy;
        }

        return transaction(async () => {
            await Workspace.query().whereKey(workspace.id).lockForUpdate().first();

            return (
                (await workspace.machinePolicies().where('is_default', true).first()) ??
                (await workspace.machinePolicies().create({ name: __('Default'), is_default: true, ...MachinePolicy.preset(null) }))
            );
        });
    },

    async for(machine: Machine): Promise<MachinePolicy> {
        return (await MachinePolicies.resolve(machine)).policy;
    },

    /** A machine follows the policy it picked itself, else the first policy (by position) whose rules match it, else the workspace's default. */
    async resolve(machine: Machine, ruled: MachinePolicy[] | null = null, fallback: MachinePolicy | null = null): Promise<{ policy: MachinePolicy; from: 'machine' | 'rule' | 'default' }> {
        if (machine.machine_policy_id !== null && machine.machine_policy_id !== undefined) {
            const own = await machine.related<MachinePolicy | null>('policy');
            if (own !== null) return { policy: own, from: 'machine' };
        }

        for (const policy of ruled ?? (await MachinePolicies.ruled(machine.workspace_id))) {
            if (await policy.appliesTo(machine)) return { policy, from: 'rule' };
        }

        return { policy: fallback ?? (await MachinePolicies.defaultFor((await machine.related<Workspace>('workspace'))!)), from: 'default' };
    },

    async ruled(workspaceId: number): Promise<MachinePolicy[]> {
        const policies = await MachinePolicy.query().where('workspace_id', workspaceId).whereNotNull('applies_to').orderBy('position').orderBy('id').get();
        return policies.filter((policy) => (policy.applies_to ?? []).length > 0);
    },

    /** Cleans the rules a policy applies by. A tag rule may name its tag by id or name; it's kept by id so renaming the tag doesn't break it. */
    async rules(workspace: Workspace, given: { field: unknown; value: unknown }[], errorKey = 'appliesTo'): Promise<PolicyRule[]> {
        const rules = new Map<string, PolicyRule>();
        for (const rule of given) {
            const field = String(rule.field ?? '');
            let value = String(rule.value ?? '').trim();
            if (field === 'tag') {
                const tag = await Tags.find(workspace, value);
                if (tag === null) {
                    throw ValidationException.withMessages({ [errorKey]: __('There’s no tag “:name” here.', { name: value }) });
                }
                value = String(tag.id);
            }
            const key = `${field}=${value.toLowerCase()}`;
            // PHP arrays keep a key's first position when it is set again.
            rules.set(key, { field, value });
        }
        return [...rules.values()];
    },

    /** A rule as people read it: a tag rule names its tag. */
    async describeRule(workspace: Workspace, rule: PolicyRule | null): Promise<PolicyRule | null> {
        if (rule === null || rule.field !== 'tag') return rule;
        const name = await workspace.tags().whereKey(Number.parseInt(rule.value, 10) || 0).value<string>('name');
        return { field: 'tag', value: name ?? rule.value };
    },

    async following(policy: MachinePolicy): Promise<Builder<Machine>> {
        const workspace = (await policy.related<Workspace>('workspace'))!;
        const effective = await MachinePolicies.effective(workspace, null);
        const ids = [...effective.entries()].filter(([, id]) => id === policy.id).map(([machine]) => machine);

        return Machine.query().where('workspace_id', policy.workspace_id).whereIn('id', ids);
    },

    async enrolSettings(machine: Machine): Promise<Record<string, unknown>> {
        return { ...(await MachinePolicies.for(machine)).toDaemon() };
    },

    async push(machines: Iterable<Machine | number>): Promise<void> {
        const { ApplyMachinePolicy } = await import('@/server/jobs/ApplyMachinePolicy');
        for (const machine of machines) {
            await ApplyMachinePolicy.dispatch(typeof machine === 'number' ? machine : machine.id).afterCommit();
        }
    },

    /** Runs a change, then sends their policy to the machines whose policy it changed (once, from the outermost change). */
    async whileChanging<T>(workspace: Workspace, machineIds: Iterable<number>, change: () => T | Promise<T>): Promise<T> {
        const ids = [...new Set([...machineIds].map((id) => Math.trunc(Number(id))))];
        // A change made inside another (tags saved with a machine's details)
        // leaves the sending to the outer one, so a machine gets its policy once.
        const outer = changing() === null;
        if (outer) setScoped(CHANGING, new Set<number>());
        const seen = changing()!;
        let result: T;
        try {
            const before = await MachinePolicies.effective(workspace, ids);
            result = await change();
            const after = await MachinePolicies.effective(workspace, ids);
            for (const [id, policy] of after) {
                if (before.get(id) !== policy) seen.add(id);
            }
        } finally {
            if (outer) forgetScoped(CHANGING);
        }
        if (outer) await MachinePolicies.push(seen);

        return result;
    },

    /** The id of the policy each machine follows. */
    async effective(workspace: Workspace | number, ids: number[] | null = null): Promise<Map<number, number>> {
        if (ids !== null && ids.length === 0) return new Map();
        const ws = typeof workspace === 'number' ? (await Workspace.query().find(workspace))! : workspace;
        const ruled = await MachinePolicies.ruled(workspaceIdOf(ws));
        const fallback = await MachinePolicies.defaultFor(ws);

        const query = ws.machines().with('policy', 'tags');
        if (ids !== null) query.whereIn('id', ids);
        const out = new Map<number, number>();
        for (const machine of await query.get()) {
            out.set(machine.id, (await MachinePolicies.resolve(machine, ruled, fallback)).policy.id);
        }
        return out;
    },

    async sync(machine: Machine, reported: Record<string, unknown> | null = null): Promise<boolean> {
        const policy = await MachinePolicies.for(machine);
        let wanted: Record<string, unknown> = { ...policy.toDaemon() };
        if (reported !== null) {
            wanted = Object.fromEntries(Object.entries(wanted).filter(([key, value]) => key in reported && reported[key] !== value));
        }

        machine.forceFill({ log_ip_masking: policy.log_ip_masking });

        if (Object.keys(wanted).length === 0) {
            await machine.forceFill({ policy_pending: false }).save();
            return true;
        }

        try {
            if (machine.uid === null || machine.uid === undefined) {
                throw new RuntimeException('Not connected yet.');
            }
            // app(DaemonGatewayClient::class): a test can bind a fake under the PHP class name.
            const gateway = app.make<DaemonGatewayClient>('App\\Support\\DaemonGatewayClient', () => new DaemonGatewayClient());
            await gateway.control(machine, { type: 'reconfigure', ...wanted });
            await machine.forceFill({ policy_pending: false }).save();
            return true;
        } catch (e) {
            if (!(e instanceof RuntimeException)) throw e;
            await machine.forceFill({ policy_pending: true }).save();
            return false;
        }
    },
};
