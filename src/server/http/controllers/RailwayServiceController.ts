/**
 * Managing a service imported from Railway from its page (RailwayActions): restart, redeploy,
 * deploy the latest commit, stop, roll back, cancel a deploy, change its CPU, memory and
 * replicas, and read a deployment's log. New in the port, not from the Laravel app.
 *
 *   action     POST {workspace}/external-services/{externalService}/railway/actions                          workspace.external-services.railway.action     #[Audited]
 *   resources  PUT  {workspace}/external-services/{externalService}/railway/resources                        workspace.external-services.railway.resources  #[Audited]
 *   logs       GET  {workspace}/external-services/{externalService}/railway/deployments/{deployment}/logs   workspace.external-services.railway.logs
 */
import { Gate } from '@/server/auth/gate';
import { __ } from '@/server/laravel/translator';
import { ValidationException } from '@/server/laravel/validation';
import { Activity } from '@/server/models/Activity';
import type { ExternalService } from '@/server/models/ExternalService';
import type { RailwayService } from '@/server/models/RailwayService';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Audited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { IntegrationFailed } from '@/server/support/Integrations/IntegrationFailed';
import { RAILWAY_ACTIONS, RailwayActions, type RailwayAction, type RailwayLogKind } from '@/server/support/Integrations/Railway/RailwayActions';
import { RailwaySize, type RailwaySizeParts as Size } from '@/server/support/Integrations/Railway/RailwaySize';
import { Inertia } from '../inertia';
import type { Request } from '../Request';
import { back } from '../redirect';
import { abortIf, abortUnless, json, type JsonResponse } from '../responses';
import type { Handler } from '../types';

export const audit: ControllerAudit = { action: Audited, resources: Audited };

/** The workspace, the external service and its Railway row; 404 for another workspace's service or one not imported from Railway. */
export async function railwayOf(req: Request): Promise<[Workspace, ExternalService, RailwayService]> {
    const workspace = req.routeParameter<Workspace>('workspace');
    const service = req.routeParameter<ExternalService>('externalService');
    abortUnless(service.workspace_id === workspace.id, 404);
    const row = await service.related<RailwayService | null>('railway');
    abortIf(row === null, 404);

    return [workspace, service, row!];
}

/** Railway's failure as an error under `key`. */
export async function call<T>(work: () => Promise<T>, key = 'railway'): Promise<T> {
    try {
        return await work();
    } catch (e) {
        if (!(e instanceof IntegrationFailed)) throw e;
        throw ValidationException.withMessages({ [key]: e.message });
    }
}

/** What the toast says while Railway does it. */
function doing(action: RailwayAction, name: string): string {
    switch (action) {
        case 'restart':
            return __('Restarting :name.', { name });
        case 'redeploy':
            return __('Redeploying :name.', { name });
        case 'deploy_latest':
            return __('Deploying the latest commit of :name.', { name });
        case 'stop':
            return __('Stopping :name.', { name });
        case 'rollback':
            return __('Rolling back :name.', { name });
        case 'cancel':
            return __('Cancelling the deploy of :name.', { name });
    }
}

export const action: Handler = async (req) => {
    const [workspace, service, row] = await railwayOf(req);
    await Gate.authorize('manageMachines', workspace);
    const data = await req.validate(
        {
            action: ['required', 'string', 'in:' + RAILWAY_ACTIONS.join(',')],
            deployment_id: ['nullable', 'required_if:action,rollback,cancel', 'string', 'max:64'],
        },
        { 'deployment_id.required_if': __('Pick a deploy first.') },
    );
    const chosen = String(data.action) as RailwayAction;
    const deploymentId = chosen === 'rollback' || chosen === 'cancel' ? String(data.deployment_id) : null;

    await call(() => RailwayActions.make().run(row, chosen, deploymentId));
    await Activity.record(workspace, 'external_service.railway_action', service.name, null, req.user<User>(), { action: chosen });
    Inertia.flash('toast', { type: 'success', message: doing(chosen, service.name) });

    return back();
};

export const resources: Handler = async (req) => {
    const [workspace, service, row] = await railwayOf(req);
    await Gate.authorize('manageMachines', workspace);
    const { vcpus, memoryGb, replicas } = RailwayActions.BOUNDS;
    const cpuWords = __('CPU is a number of vCPU from :min to :max.', { min: vcpus[0], max: vcpus[1] });
    const memoryWords = __('Memory is a number of GB from :min to :max.', { min: memoryGb[0], max: memoryGb[1] });
    const replicaWords = __('Replicas is a whole number from :min to :max.', { min: replicas[0], max: replicas[1] });
    const data = await req.validate(
        {
            vcpus: ['nullable', 'numeric', `between:${vcpus[0]},${vcpus[1]}`],
            memory_gb: ['nullable', 'numeric', `between:${memoryGb[0]},${memoryGb[1]}`],
            replicas: ['nullable', 'integer', `between:${replicas[0]},${replicas[1]}`],
        },
        {
            'vcpus.numeric': cpuWords,
            'vcpus.between': cpuWords,
            'memory_gb.numeric': memoryWords,
            'memory_gb.between': memoryWords,
            'replicas.integer': replicaWords,
            'replicas.between': replicaWords,
        },
    );
    const given = (key: string): number | undefined => (data[key] === null || data[key] === undefined || data[key] === '' ? undefined : Number(data[key]));
    const asked: Size = { vcpus: given('vcpus'), memoryGb: given('memory_gb'), replicas: given('replicas') };

    const resized = await call(() => RailwayActions.make().resize(row, asked));
    const changed = Object.keys(resized.to) as (keyof Size)[];
    const size = RailwaySize.label(resized.to);
    await Activity.record(workspace, 'external_service.railway_resize', service.name, null, req.user<User>(), {
        from: RailwaySize.toMeta(Object.fromEntries(changed.map((key) => [key, resized.from[key] ?? null]))),
        to: RailwaySize.toMeta(resized.to),
    });

    if (resized.error !== null) {
        const all = (Object.keys(asked) as (keyof Size)[]).every((key) => asked[key] === undefined || changed.includes(key));

        return back().withErrors({
            railway: all
                ? __('Changed :name to :size, but Railway didn’t redeploy it, so it takes effect at its next deploy. :reason', { name: service.name, size, reason: resized.error })
                : __('Railway changed :name to :size but turned down the rest. :reason', { name: service.name, size, reason: resized.error }),
        });
    }
    Inertia.flash('toast', {
        type: 'success',
        message: resized.redeployed
            ? __('Changing :name to :size. Railway redeploys it to apply that.', { name: service.name, size })
            : __('Changed :name to :size. It takes effect at its next deploy.', { name: service.name, size }),
    });

    return back();
};

export const logs: Handler = async (req) => {
    const [workspace, , row] = await railwayOf(req);
    // Logs can hold secrets, so reading them takes the role that changes the service.
    await Gate.authorize('manageMachines', workspace);
    const deploymentId = String(req.routeParameter<string>('deployment'));
    const data = await req.validate({ kind: ['required', 'string', 'in:build,deploy'] });
    const kind = String(data.kind) as RailwayLogKind;

    let lines;
    try {
        lines = await RailwayActions.make().logs(row, deploymentId, kind);
    } catch (e) {
        if (e instanceof ValidationException) return noStore(json({ error: Object.values(e.errors).flat()[0] ?? '' }, 422));
        if (!(e instanceof IntegrationFailed)) throw e;
        return noStore(json({ error: e.message }, 422));
    }
    abortIf(lines === null, 404);

    return noStore(json({ kind, deploymentId, lines }));
};

function noStore(response: JsonResponse): JsonResponse {
    response.headers.set('Cache-Control', 'no-store, private');

    return response;
}
