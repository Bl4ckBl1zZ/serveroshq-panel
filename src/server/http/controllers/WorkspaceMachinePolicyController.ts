/**
 * App\Http\Controllers\WorkspaceMachinePolicyController (app/Http/Controllers/WorkspaceMachinePolicyController.php):
 * the workspace's machine policies: what each machine collects and how it updates.
 *
 *   show            GET    {workspace}/settings/machine-policies                           workspace.settings.machine-policies
 *   store           POST   {workspace}/settings/machine-policies                           .store            #[Audited]
 *   reorder         POST   {workspace}/settings/machine-policies/order                     .reorder          #[Audited]
 *   update          PUT    {workspace}/settings/machine-policies/{policy}                  .update           #[Audited]
 *   makeDefault     POST   {workspace}/settings/machine-policies/{policy}/default          .default          #[Audited]
 *   installUpdates  POST   {workspace}/settings/machine-policies/{policy}/install-updates  .install-updates  #[Audited]
 *   destroy         DELETE {workspace}/settings/machine-policies/{policy}                  .destroy          #[Audited]
 */
import { Gate } from '@/server/auth/gate';
import { transaction } from '@/server/db';
import { config } from '@/server/laravel/config';
import { __, transChoice } from '@/server/laravel/translator';
import { Rule, ValidationException } from '@/server/laravel/validation';
import { Activity } from '@/server/models/Activity';
import { DaemonRelease } from '@/server/models/DaemonRelease';
import type { Machine } from '@/server/models/Machine';
import { MachinePolicy } from '@/server/models/MachinePolicy';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Audited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { DaemonUpdates } from '@/server/support/DaemonUpdates';
import { MachineDataEraser } from '@/server/support/Machines/MachineDataEraser';
import { MachineMetadata } from '@/server/support/Machines/MachineMetadata';
import { MachinePolicies } from '@/server/support/Machines/MachinePolicies';
import { UpdateRestarts } from '@/server/support/Machines/UpdateRestarts';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { Tags } from '@/server/support/Tags/Tags';
import { inertia, Inertia } from '../inertia';
import type { Request } from '../Request';
import { back } from '../redirect';
import { abortUnless } from '../responses';
import type { Handler } from '../types';

export const audit: ControllerAudit = { store: Audited, update: Audited, reorder: Audited, makeDefault: Audited, destroy: Audited, installUpdates: Audited };

type Bag = Record<string, unknown>;

const values = (v: unknown): unknown[] => (Array.isArray(v) ? v : v !== null && typeof v === 'object' ? Object.values(v) : []);
/** PHP's (bool) of a validated `boolean` field. */
const bool = (v: unknown): boolean => v === true || v === 1 || v === '1' || v === 'true' || v === 'on' || v === 'yes';

async function machineIds(workspace: Workspace): Promise<number[]> {
    return (await workspace.machines().pluck<number>('id')).map(Number);
}

export const show: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const fallback = await MachinePolicies.defaultFor(workspace);
    const policies = await workspace.machinePolicies().orderByDesc('is_default').orderBy('position').orderBy('id').get();
    const assigned = await MachinePolicies.effective(workspace);
    const machines = new Map<number, Machine>();
    for (const machine of await workspace.machines().get()) machines.set(machine.id, machine);

    const rows: Bag[] = [];
    for (const policy of policies) {
        const following = [...assigned.entries()].filter(([, id]) => id === policy.id).map(([machine]) => machines.get(machine)).filter((m): m is Machine => m !== undefined);
        let updatable = 0;
        if (policy.updates !== 'automatic') {
            for (const machine of following) {
                if ((await DaemonUpdates.available(machine)) !== null) updatable++;
            }
        }
        rows.push({
            ...policy.toPageProps(),
            machines: following.length,
            pending: following.filter((machine) => machine.policy_pending === true).length,
            outdated: following.filter((machine) => !DaemonJobQueue.canFollowPolicy(machine)).map((machine) => machine.name),
            updatable,
        });
    }

    const versions = [...new Set((await DaemonRelease.query().where('channel', 'stable').get()).map((release) => release.version))];
    versions.sort((a, b) => DaemonRelease.compare(b, a));

    return inertia('workspace/settings/MachinePolicies', {
        workspace: await workspace.toPageProps(),
        canManage: await Gate.allows('manageMachines', workspace),
        defaultPolicyId: fallback.id,
        policies: rows,
        metadata: await MachineMetadata.inUse(workspace),
        tags: await Tags.forPage(workspace),
        releases: versions.slice(0, 20),
        since: 'v' + String(config('daemon.policy_since') ?? ''),
    });
};

interface Validated {
    name: string;
    settings: Bag;
    clear_logs: boolean;
}

/** The policy's protected services as given, or as they were when the field was left out. */
function protectedServices(data: Bag, policy: MachinePolicy | null): string[] | null {
    if (data.protected_services !== undefined) {
        const units = UpdateRestarts.clean(data.protected_services ?? []);
        return units.length === 0 ? null : units;
    }
    const kept = (policy?.protected_services ?? []) as string[];

    return kept.length === 0 ? null : kept;
}

async function validated(req: Request, workspace: Workspace, policy: MachinePolicy | null = null): Promise<Validated> {
    const unique = Rule.unique('machine_policies', 'name').where('workspace_id', workspace.id);
    if (policy !== null) unique.ignore(policy.id);
    const data = await req.validate(
        {
            name: ['required', 'string', 'max:60', unique],
            discovery: ['required', 'boolean'],
            logs: ['required', 'boolean'],
            log_ip_masking: ['required', Rule.in([...MachinePolicy.MASKING])],
            security_watch: ['required', 'boolean'],
            error_reports: ['sometimes', 'boolean'],
            status_page_new: ['required', 'boolean'],
            docker_cleanup: ['sometimes', 'boolean'],
            updates: ['required', Rule.in([...MachinePolicy.UPDATES])],
            pinned_version: ['nullable', 'required_if:updates,pinned', 'string', Rule.exists('daemon_releases', 'version').where('channel', 'stable')],
            applies_to: ['sometimes', 'nullable', 'array', 'max:20'],
            'applies_to.*.field': [
                'required',
                'string',
                'max:50',
                (_attribute: string, value: unknown, fail: (message: string) => unknown) => {
                    if (!MachineMetadata.validField(String(value ?? ''))) fail(__('Pick provider, region, tier or a tag.'));
                },
            ],
            'applies_to.*.value': ['required', 'string', 'max:' + MachineMetadata.MAX_VALUE],
            clear_logs: ['sometimes', 'boolean'],
            ...UpdateRestarts.rules('protected_services'),
        },
        {
            'name.unique': __('There’s already a policy with that name.'),
            'pinned_version.required_if': __('Pick the version to stay on.'),
            'pinned_version.exists': __('That isn’t a released version.'),
        },
    );

    const given = values(data.applies_to ?? []).map((rule) => rule as { field: unknown; value: unknown });
    const rules = await MachinePolicies.rules(workspace, given, 'applies_to');

    return {
        name: String(data.name).trim(),
        settings: {
            discovery: bool(data.discovery),
            logs: bool(data.logs),
            log_ip_masking: data.log_ip_masking,
            security_watch: bool(data.security_watch),
            error_reports: data.error_reports !== undefined ? bool(data.error_reports) : (policy?.error_reports ?? true) === true,
            status_page_new: bool(data.status_page_new),
            docker_cleanup: data.docker_cleanup !== undefined ? bool(data.docker_cleanup) : (policy?.docker_cleanup ?? true),
            updates: data.updates,
            pinned_version: data.updates === 'pinned' ? data.pinned_version : null,
            applies_to: (policy?.is_default ?? false) || rules.length === 0 ? null : rules,
            protected_services: protectedServices(data, policy),
        },
        clear_logs: bool(data.clear_logs ?? false),
    };
}

export const store: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    await Gate.authorize('manageMachines', workspace);
    const data = await validated(req, workspace);

    const policy = await MachinePolicies.whileChanging(workspace, await machineIds(workspace), async () =>
        workspace.machinePolicies().create({
            ...data.settings,
            name: data.name,
            position: Math.trunc(Number((await workspace.machinePolicies().max('position')) ?? 0)) + 1,
        }),
    );
    await Activity.record(workspace, 'machine_policy.create', policy.name);

    return back();
};

export const update: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const policy = req.routeParameter<MachinePolicy>('policy');
    abortUnless(policy.workspace_id === workspace.id, 404);
    await Gate.authorize('manageMachines', workspace);
    const data = await validated(req, workspace, policy);

    policy.fill({ ...data.settings, name: data.name });
    if (!policy.isDirty()) {
        AuditContext.nothingChanged();
        return back();
    }
    const narrowed = (policy.isDirty('logs') && !policy.logs) || (policy.logs && policy.isDirty('log_ip_masking') && policy.getOriginal('log_ip_masking') === 'off');
    const settingsChanged = policy.isDirty(['discovery', 'logs', 'log_ip_masking', 'security_watch', 'error_reports', 'updates', 'pinned_version']);

    await MachinePolicies.whileChanging(workspace, await machineIds(workspace), () => policy.save());
    const machines = (await (await MachinePolicies.following(policy)).pluck<number>('id')).map(Number);
    if (settingsChanged) {
        await MachinePolicies.push(machines);
    }
    await Activity.record(workspace, 'machine_policy.update', policy.name, null, null, { machines: machines.length });

    if (narrowed && data.clear_logs) {
        const { ClearMachineData } = await import('@/server/jobs/ClearMachineData');
        const userId = (req.user<User>() as User).id;
        for (const id of machines) {
            await ClearMachineData.dispatch(id, MachineDataEraser.forFeature('logs'), userId, false).afterCommit();
        }
    }

    return back();
};

export const reorder: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    await Gate.authorize('manageMachines', workspace);
    const data = await req.validate({
        policies: ['required', 'array', 'max:200'],
        'policies.*': ['integer', Rule.exists('machine_policies', 'id').where('workspace_id', workspace.id)],
    });
    const given = [...new Set(values(data.policies).map((id) => Math.trunc(Number(id))))];
    const rest = (await workspace.machinePolicies().whereNotIn('id', given).orderBy('position').orderBy('id').pluck<number>('id')).map(Number);
    const order = [...given, ...rest];
    const before = (await workspace.machinePolicies().orderBy('position').orderBy('id').pluck<number>('id')).map(Number);
    if (JSON.stringify(before) === JSON.stringify(order)) {
        AuditContext.nothingChanged();
        return back();
    }

    await MachinePolicies.whileChanging(workspace, await machineIds(workspace), () =>
        transaction(async () => {
            for (const [position, id] of order.entries()) {
                await workspace.machinePolicies().whereKey(id).update({ position: position + 1 });
            }
        }),
    );
    await Activity.record(workspace, 'machine_policy.reorder', null);

    return back();
};

export const makeDefault: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const policy = req.routeParameter<MachinePolicy>('policy');
    abortUnless(policy.workspace_id === workspace.id, 404);
    await Gate.authorize('manageMachines', workspace);
    if (policy.is_default) {
        AuditContext.nothingChanged();
        return back();
    }

    await MachinePolicies.whileChanging(workspace, await machineIds(workspace), () =>
        transaction(async () => {
            await workspace.machinePolicies().where('is_default', true).update({ is_default: false });
            await policy.forceFill({ is_default: true, applies_to: null }).save();
        }),
    );
    await Activity.record(workspace, 'machine_policy.default', policy.name);

    return back();
};

export const destroy: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const policy = req.routeParameter<MachinePolicy>('policy');
    abortUnless(policy.workspace_id === workspace.id, 404);
    await Gate.authorize('manageMachines', workspace);
    if (policy.is_default) {
        return back().withErrors({ policy: __('Make another policy the default first.') });
    }

    await MachinePolicies.whileChanging(workspace, await machineIds(workspace), () => policy.delete());
    await Activity.record(workspace, 'machine_policy.delete', policy.name);

    return back();
};

export const installUpdates: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const policy = req.routeParameter<MachinePolicy>('policy');
    abortUnless(policy.workspace_id === workspace.id, 404);
    await Gate.authorize('manageMachines', workspace);
    const updates = DaemonUpdates.make();

    let sent = 0;
    const missed: string[] = [];
    for (const machine of await (await MachinePolicies.following(policy)).get()) {
        if ((await DaemonUpdates.available(machine)) === null) continue;
        try {
            const release = await updates.install(machine);
            await Activity.record(workspace, 'machine.daemon_update', machine.name, machine, null, { from: machine.daemon_version, to: release.version });
            sent++;
        } catch (e) {
            if (!(e instanceof RuntimeException)) throw e;
            missed.push(machine.name);
        }
    }
    if (sent === 0 && missed.length === 0) {
        throw ValidationException.withMessages({ update: __('Every machine that follows it is up to date.') });
    }
    Inertia.flash('toast', {
        type: missed.length === 0 ? 'success' : 'warning',
        message:
            missed.length === 0
                ? transChoice('{1} Updating 1 machine. It reconnects by itself in a minute or so.|[2,*] Updating :count machines. They reconnect by themselves in a minute or so.', sent, { count: sent })
                : __('Updating :sent. Couldn’t reach :names: try again once they’re online.', { sent, names: missed.join(', ') }),
    });

    return back();
};
