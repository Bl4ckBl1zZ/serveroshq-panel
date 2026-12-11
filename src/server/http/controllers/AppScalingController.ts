/**
 * App\Http\Controllers\AppScalingController (app/Http/Controllers/AppScalingController.php):
 * an app's Scaling tab: how many copies it runs, by hand or on its own, and the log of every
 * scaling decision.
 *
 *   show    GET {workspace}/machines/{machine}/apps/{service}/scaling   #[NotAudited]
 *   update              PUT    .../apps/{service}/scaling                                   #[Audited]
 *   updateLoadBalancer  PUT    .../apps/{service}/scaling/load-balancer                     #[Audited]
 *   syncLoadBalancer    POST   .../apps/{service}/scaling/load-balancer/sync                #[Audited]
 *   updateElastic       PUT    .../apps/{service}/scaling/elastic                           #[Audited]
 *   provisionElastic    POST   .../apps/{service}/scaling/elastic/provision                 #[Audited]
 *   terminateElastic    DELETE .../apps/{service}/scaling/elastic/{elasticNode}             #[Audited]
 *   elasticOptions      GET    .../apps/{service}/scaling/elastic/options/{integration}     #[NotAudited]
 */
import { Gate } from '@/server/auth/gate';
import { __ } from '@/server/laravel/translator';
import { ValidationException } from '@/server/laravel/validation';
import { Activity } from '@/server/models/Activity';
import type { AppElasticNode } from '@/server/models/AppElasticNode';
import type { Integration } from '@/server/models/Integration';
import { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Audited, NotAudited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { AppScaling } from '@/server/support/Deploys/AppScaling';
import { ElasticNodes } from '@/server/support/Deploys/ElasticNodes';
import { AppLoadBalancing } from '@/server/support/Deploys/LoadBalancing/AppLoadBalancing';
import { IntegrationFailed } from '@/server/support/Integrations/IntegrationFailed';
import { abortIf, abortUnless, json } from '../responses';
import type { Handler } from '../types';
import { AppVersionController } from './AppVersionController';

export const audit: ControllerAudit = {
    show: NotAudited('Shows an app’s scaling and its log; nothing changes'),
    update: Audited,
    updateLoadBalancer: Audited,
    syncLoadBalancer: Audited,
    updateElastic: Audited,
    provisionElastic: Audited,
    terminateElastic: Audited,
    elasticOptions: NotAudited('Lists cloud provider regions, server types, and OS images; nothing changes'),
};

const sorted = (ids: number[]): string => JSON.stringify([...ids].sort((a, b) => a - b));

export const show: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    const service = String(req.routeParameter('service'));
    await Gate.authorize('view', workspace);
    abortUnless(machine.workspace_id === workspace.id, 404);
    abortIf((await AppVersionController.lastDeployOf(machine, service)) === null, 404, 'This service wasn’t deployed from code.');

    return json(await AppScaling.props(machine, service));
};

export const update: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    const service = String(req.routeParameter('service'));
    await Gate.authorize('manageMachines', workspace);
    abortUnless(machine.workspace_id === workspace.id, 404);
    abortIf((await AppVersionController.lastDeployOf(machine, service)) === null, 404, 'This service wasn’t deployed from code.');

    const before = await AppScaling.setting(machine, service);
    const changed = await AppScaling.make().change(machine, service, req.only([
        'mode',
        'replicas',
        'min',
        'max',
        'cpu_target',
        'memory_target',
        'rps_target',
        'p95_target_ms',
        'up_cooldown_secs',
        'down_cooldown_secs',
        'max_step',
        'coordinated_rollout',
        'shared_storage',
        'compose_service',
        'nodes',
    ]), req.user<User>() as User);
    const after = changed.setting;
    const same = before.mode === after.mode && sorted(before.nodes) === sorted(after.nodes)
        && before.coordinatedRollout === after.coordinatedRollout
        && before.sharedStorage === after.sharedStorage
        && before.composeService === after.composeService
        && before.upCooldownSecs === after.upCooldownSecs
        && before.downCooldownSecs === after.downCooldownSecs
        && before.maxStep === after.maxStep
        && (after.mode === 'manual'
            ? before.replicas === after.replicas
            : after.mode === 'auto'
                ? before.min === after.min && before.max === after.max && before.cpuTarget === after.cpuTarget
                    && before.memoryTarget === after.memoryTarget && before.rpsTarget === after.rpsTarget && before.p95TargetMs === after.p95TargetMs
                : true);
    if (same && changed.job === null) {
        AuditContext.nothingChanged();
    } else {
        // The other machines it may run on, by name.
        const nodes = after.nodes.length === 0 ? {} : { nodes: await Machine.query().whereKey(after.nodes).orderBy('name').pluck<string>('name') };
        await Activity.record(workspace, 'app.scaling', service, machine, null, after.mode === 'manual'
            ? { mode: 'manual', replicas: after.replicas, ...nodes }
            : after.mode === 'auto'
                ? { mode: 'auto', min: after.min, max: after.max, cpu_target: after.cpuTarget, ...nodes }
                : { mode: 'off' });
    }

    return json({ ...(await AppScaling.props((await machine.fresh()) ?? machine, service)), jobId: changed.job?.id ?? null });
};

/** The workspace, machine and app of a scaling route, checked as every change here does. */
const scalingRoute = async (req: Parameters<Handler>[0]): Promise<{ workspace: Workspace; machine: Machine; service: string }> => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    const service = String(req.routeParameter('service'));
    await Gate.authorize('manageMachines', workspace);
    abortUnless(machine.workspace_id === workspace.id, 404);
    abortIf((await AppVersionController.lastDeployOf(machine, service)) === null, 404, 'This service wasn’t deployed from code.');

    return { workspace, machine, service };
};

export const updateLoadBalancer: Handler = async (req) => {
    const { machine, service } = await scalingRoute(req);

    await AppLoadBalancing.make().save(machine, service, req.only([
        'driver',
        'steering',
        'session_affinity',
        'tls_mode',
        'edge_nodes',
        'integration_id',
        'region',
        'protocol',
        'force_dns_fallback',
        'origin_ca_cert',
        'origin_ca_key',
        'clear_origin_ca',
    ]), req.user<User>() as User);

    return json(await AppScaling.props((await machine.fresh()) ?? machine, service));
};

export const syncLoadBalancer: Handler = async (req) => {
    const { workspace, machine, service } = await scalingRoute(req);

    const row = await AppLoadBalancing.make().sync(machine, service, req.user<User>() as User);
    await Activity.record(workspace, 'app.load_balancer', service, machine, req.user<User>() as User, {
        driver: row.driver,
        mode: row.mode,
        state: row.state,
    });

    return json(await AppScaling.props((await machine.fresh()) ?? machine, service));
};

export const updateElastic: Handler = async (req) => {
    const { machine, service } = await scalingRoute(req);

    await ElasticNodes.make().save(machine, service, req.only([
        'enabled',
        'integration_id',
        'location',
        'server_type',
        'image',
        'min_nodes',
        'max_nodes',
        'idle_minutes',
        'hourly_cap',
    ]), req.user<User>() as User);

    return json(await AppScaling.props((await machine.fresh()) ?? machine, service));
};

export const provisionElastic: Handler = async (req) => {
    const { machine, service } = await scalingRoute(req);

    const result = await ElasticNodes.make().provision(machine, service, req.user<User>() as User, 'manual');
    if (!result.created) {
        throw ValidationException.withMessages({ elastic: result.reason ?? __('Couldn’t start a cloud worker right now.') });
    }

    return json(await AppScaling.props((await machine.fresh()) ?? machine, service), 201);
};

export const terminateElastic: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    const service = String(req.routeParameter('service'));
    const elasticNode = req.routeParameter<AppElasticNode>('elasticNode');
    await Gate.authorize('manageMachines', workspace);
    abortUnless(machine.workspace_id === workspace.id, 404);
    abortUnless(elasticNode.machine_id === machine.id && elasticNode.service === service, 404);

    await ElasticNodes.make().terminate(elasticNode, req.user<User>() as User, 'manual');

    return json(await AppScaling.props((await machine.fresh()) ?? machine, service));
};

export const elasticOptions: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    const service = String(req.routeParameter('service'));
    const integration = req.routeParameter<Integration>('integration');
    await Gate.authorize('manageMachines', workspace);
    abortUnless(machine.workspace_id === workspace.id && integration.workspace_id === workspace.id, 404);
    abortIf((await AppVersionController.lastDeployOf(machine, service)) === null, 404, 'This service wasn’t deployed from code.');

    try {
        return json(await ElasticNodes.make().options(integration)).header('Cache-Control', 'no-store');
    } catch (e) {
        if (!(e instanceof IntegrationFailed)) throw e;

        return json({ error: e.message }, 422);
    }
};
