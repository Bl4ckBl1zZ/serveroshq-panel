/**
 * App\Http\Controllers\DaemonConnectController (app/Http/Controllers/DaemonConnectController.php):
 * the Connect machine dialog.
 *
 *   options  GET  {workspace}/machines/connect/options              policies, tags and cloud accounts to pick from
 *   store    POST {workspace}/machines/connect                      a one-time join command   #[NotAudited]
 *   status   GET  {workspace}/machines/connect/{enrolment}/status   how far the machine has got
 */
import { CreateJoinCommand, type JoinCommand } from '@/server/actions/Machines/CreateJoinCommand';
import { Gate } from '@/server/auth/gate';
import { __ } from '@/server/laravel/translator';
import { Rule } from '@/server/laravel/validation';
import type { DaemonEnrolment } from '@/server/models/DaemonEnrolment';
import type { Integration } from '@/server/models/Integration';
import type { Machine } from '@/server/models/Machine';
import type { MachinePolicy } from '@/server/models/MachinePolicy';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { NotAudited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { Edition } from '@/server/support/Edition';
import { Capability } from '@/server/support/Integrations/Capability';
import { IntegrationProviders } from '@/server/support/Integrations/IntegrationProviders';
import { MachinePolicies } from '@/server/support/Machines/MachinePolicies';
import { Tags } from '@/server/support/Tags/Tags';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { abortUnless, json } from '../responses';
import type { Handler } from '../types';

export const audit: ControllerAudit = {
    store: NotAudited('Only makes a join command; the machine joining is recorded when it enrols, credited to whoever made the command'),
};

const noStore = { 'Cache-Control': 'no-store' };


export const options: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    await Gate.authorize('manageMachines', workspace);

    const fallback = await MachinePolicies.defaultFor(workspace);
    const policies: MachinePolicy[] = await workspace.machinePolicies().orderByDesc('is_default').orderBy('name').get();
    const integrations: Integration[] = await workspace.integrations().orderBy('label').get();
    const clouds: Record<string, unknown>[] = [];
    for (const integration of integrations) {
        const provider = IntegrationProviders.make().find(integration.provider);
        if (provider?.can(Capability.Servers) !== true) continue;
        clouds.push({
            id: integration.id,
            provider: integration.provider,
            name: provider.name(),
            label: integration.label,
            canCreate: provider.can(Capability.CreateServers),
        });
    }

    return json(
        {
            defaultPolicyId: fallback.id,
            policies: policies.map((policy) => policy.toPageProps()),
            tags: await Tags.forPage(workspace),
            clouds,
        },
        200,
        noStore,
    );
};

/** MachineLimitReached::selfHostedMessage(). */
function selfHostedMessage(workspace: Workspace): string | null {
    if (!Edition.selfHosted()) return null;

    return __('This install allows :count machines per workspace. Remove one, or ask whoever runs this install to raise SERVEROS_SELF_HOSTED_MACHINES.', {
        count: String(Math.trunc(workspace.machineLimit() ?? 0)),
    });
}

export const store: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    await Gate.authorize('manageMachines', workspace);
    const data = await req.validate({
        replace: ['sometimes', 'boolean'],
        policy: ['nullable', 'integer', Rule.exists('machine_policies', 'id').where('workspace_id', workspace.id)],
        tags: ['sometimes', 'nullable', 'array', `max:${Tags.MAX_PER_RESOURCE}`],
        'tags.*': ['required'],
    });

    let created: JoinCommand | null;
    try {
        const tags = data.tags === undefined || data.tags === null ? [] : Array.isArray(data.tags) ? data.tags : Object.values(data.tags as Record<string, unknown>);
        created = await CreateJoinCommand.make().create(workspace, req.user<User>() as User, {
            replace: Boolean(data.replace ?? false) && data.replace !== '0' && data.replace !== 'false',
            policy: data.policy !== undefined && data.policy !== null ? await workspace.machinePolicies().find(req.integer('policy')) : null,
            tags: [...(await Tags.resolve(workspace, tags, true))],
        });
    } catch (e) {
        if (!(e instanceof RuntimeException)) throw e;
        return json({ error: e.message }, 503);
    }

    if (created === null) {
        return json({ error: selfHostedMessage(workspace) ?? 'This workspace has reached its machine limit.' }, 409);
    }

    return json(
        {
            command: created.command,
            expiresAt: created.enrolment.expires_at.toIso8601String(),
            enrolmentId: created.enrolment.id,
        },
        200,
        noStore,
    );
};

/** DaemonConnectController::state(). */
export function state(enrolment: DaemonEnrolment, machine: Machine | null, discovery = true): string {
    if (machine === null) return enrolment.expires_at.isPast() ? 'expired' : 'waiting';
    if (machine.last_seen_at == null) return 'enrolled';
    if (machine.inventory == null && discovery) return 'connected';
    return 'discovered';
}

export const status: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const enrolment = req.routeParameter<DaemonEnrolment>('enrolment');
    await Gate.authorize('manageMachines', workspace);
    abortUnless(enrolment.workspace_id === workspace.id, 404);

    const machine = enrolment.machine_id == null ? null : await workspace.machines().find(enrolment.machine_id);
    const discovery = machine === null ? true : (await MachinePolicies.for(machine)).discovery;
    const listeners = machine?.inventory?.listeners;

    return json(
        {
            state: state(enrolment, machine, discovery),
            machineId: machine?.id ?? null,
            machineName: machine?.name ?? null,
            services: machine === null ? 0 : machine.services_count,
            listeners: machine === null ? 0 : Array.isArray(listeners) ? listeners.length : listeners !== null && typeof listeners === 'object' ? Object.keys(listeners).length : 0,
            discovery,
        },
        200,
        noStore,
    );
};
