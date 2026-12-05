/** Managing a service imported from Railway from its page: actions, resources, deployments, logs and what the page gets. */
import { beforeEach, describe, expect, test } from 'vitest';
import { app } from '@/server/laravel/container';
import { now } from '@/server/laravel/clock';
import { RefreshRailwayService } from '@/server/jobs/RefreshRailwayService';
import { SyncRailwayServices } from '@/server/jobs/SyncRailwayServices';
import { Activity } from '@/server/models/Activity';
import { ExternalService } from '@/server/models/ExternalService';
import { Integration } from '@/server/models/Integration';
import { RailwayService } from '@/server/models/RailwayService';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Queue } from '@/server/queue';
import { ActivityLine } from '@/server/support/Activity/ActivityLine';
import { ActivityGroups } from '@/server/support/Activity/ActivityGroups';
import { Capability } from '@/server/support/Integrations/Capability';
import { RailwayActions } from '@/server/support/Integrations/Railway/RailwayActions';
import { RailwaySync } from '@/server/support/Integrations/Railway/RailwaySync';
import { UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, testClient, travel, travelTo, type TestResponse } from '@tests/harness';
import { FakeRailway } from '@tests/Support/FakeRailway';
import { deferredOnly } from './devnet.helpers';

type Row = Record<string, unknown>;

const GIB = 1024 ** 3;
const MEMBER_REFUSED = 'Railway didn’t let this token do that. Its role in the Railway workspace may not allow it.';
const FAILING = 'Railway stopped taking this token. Connect it again first.';
const UNAVAILABLE = 'Railway isn’t answering properly right now. Try again in a few minutes.';
const REFUSED = 'Railway turned the token down. Use an account or workspace token, copied in full. Project tokens don’t work here.';
const NOT_AUTHORIZED = { errors: [{ message: 'Not Authorized' }], data: null };

beforeEach(() => {
    app.instance('sleep', { usleep: () => undefined });
    travelTo('2026-12-05T21:10:00Z');
    Queue.fake();
});

const ownerOf = async (workspace: Workspace): Promise<User> => (await workspace.related<User>('owner'))!;

async function rwAccount(workspace: Workspace, attributes: Row = {}): Promise<Integration> {
    return workspace.integrations().create({
        provider: 'railway',
        label: 'Acme',
        credentials: { token: FakeRailway.TOKEN },
        fingerprint: Integration.fingerprintOf('railway', { token: FakeRailway.TOKEN }),
        meta: { workspaces: 1, workspace: 'Acme', names: 'Acme' },
        status: Integration.CONNECTED,
        last_checked_at: now(),
        ...attributes,
    });
}

/** A service imported from Railway as the import and a sync leave it. */
async function rwService(railway: FakeRailway, integration: Integration, serviceId: string, environmentId: string, name: string, details: Row = {}): Promise<{ service: ExternalService; row: RailwayService }> {
    const environment = railway.environments.get(environmentId)!;
    const project = railway.projects.get(environment.projectId)!;
    const instance = railway.instances.get(environmentId + ':' + serviceId)!;
    const service = await ExternalService.forceCreate({
        workspace_id: integration.workspace_id,
        integration_id: integration.id,
        name,
        kind: 'app',
        provider: 'Railway',
        logo: 'railway',
        resource: environmentId + ':' + serviceId,
    });
    const row = await RailwayService.forceCreate({
        workspace_id: integration.workspace_id,
        integration_id: integration.id,
        external_service_id: service.id,
        railway_workspace_id: project.workspaceId,
        project_id: project.id,
        project_name: project.name,
        environment_id: environmentId,
        environment_name: environment.name,
        service_id: serviceId,
        service_name: railway.services.get(serviceId)!.name,
        details: {
            status: 'up',
            deployment: null,
            source: instance.source,
            domains: [],
            region: instance.region,
            replicas: instance.replicas,
            dashboard: `https://railway.com/project/${project.id}/service/${serviceId}?environmentId=${environmentId}`,
            volumes: [],
            ...details,
        },
        metrics: { cpu: 0.25, cpuLimit: 8, memoryGb: 0.5, memoryLimitGb: 8, diskGb: null, networkRxGb: 0.002, networkTxGb: 0.004, at: '2026-12-05T21:10:00+00:00' },
        cost: { amount: 7.5, at: '2026-12-05T21:10:00+00:00', period: null },
        synced_at: now(),
    });

    return { service, row };
}

interface Setup {
    railway: FakeRailway;
    workspace: Workspace;
    owner: User;
    integration: Integration;
    service: ExternalService;
    row: RailwayService;
}

async function setup(serviceId = 'svc-web', environmentId = 'env-shop-prod', name = 'web', details: Row = {}): Promise<Setup> {
    const railway = FakeRailway.install();
    const workspace = await WorkspaceFactory.new().create();
    const integration = await rwAccount(workspace);
    const { service, row } = await rwService(railway, integration, serviceId, environmentId, name, details);

    return { railway, workspace, owner: await ownerOf(workspace), integration, service, row };
}

const page = (s: Pick<Setup, 'workspace' | 'service'>): string => s.workspace.url('/external-services/' + s.service.id);

async function act(s: Setup, body: Row, as: User | null = null): Promise<TestResponse> {
    return actingAs(as ?? s.owner)
        .from(page(s))
        .post(page(s) + '/railway/actions', body);
}

async function resize(s: Setup, body: Row, as: User | null = null): Promise<TestResponse> {
    return actingAs(as ?? s.owner)
        .from(page(s))
        .put(page(s) + '/railway/resources', body);
}

async function logs(s: Setup, deploymentId: string, kind: string, as: User | null = null): Promise<TestResponse> {
    return actingAs(as ?? s.owner).getJson(page(s) + `/railway/deployments/${deploymentId}/logs?kind=${kind}`);
}

/** A partial reload of only these props, as the client asks for an optional one. */
async function partial(user: User, url: string, keys: string[]): Promise<Row> {
    try {
        const response = await actingAs(user).withHeaders({ 'X-Inertia': 'true', 'X-Inertia-Partial-Component': 'workspace/ExternalServiceShow', 'X-Inertia-Partial-Data': keys.join(',') }).get(url);

        return (response.assertOk().inertiaPage() as { props: Row }).props;
    } finally {
        for (const name of ['X-Inertia', 'X-Inertia-Partial-Component', 'X-Inertia-Partial-Data']) testClient().withoutHeader(name);
    }
}

const fresh = async (row: RailwayService): Promise<RailwayService> => (await RailwayService.query().find(row.id))!;

const mutations = (railway: FakeRailway) => railway.calls.filter((call) => !['RailwayDeployments', 'RailwayLimits'].includes(call.operation));

const sentence = async (action: string): Promise<string> => ActivityLine.sentence(await Activity.query().where('action', action).orderBy('id', 'desc').firstOrFail());

describe('actions', () => {
    test('restart restarts the running deployment, shows the service pending, records it and reads it again soon', async () => {
        const s = await setup();
        await s.row.forceFill({ details: { ...s.row.details, status: 'up' } }).save();
        // The account's sync is waiting, and holds its lock.
        await SyncRailwayServices.dispatch(s.integration.id);

        (await act(s, { action: 'restart' })).assertSessionHasNoErrors().assertRedirect(page(s)).assertInertiaFlash('toast.message', 'Restarting web.');

        expect(s.railway.operations()).toEqual(['RailwayDeployments', 'RailwayRestartDeployment']);
        expect(s.railway.calls[0].variables).toEqual({ projectId: 'prj-shop', environmentId: 'env-shop-prod', serviceId: 'svc-web' });
        expect(s.railway.calls[1].variables).toEqual({ id: 'dep-1' });
        expect(s.railway.deployments.get('dep-1')!.restarts).toBe(1);
        expect((await fresh(s.row)).details?.status).toBe('pending');

        const activity = await Activity.query().where('action', 'external_service.railway_action').sole();
        expect(activity.meta).toEqual({ action: 'restart' });
        expect(await ActivityLine.sentence(activity)).toBe(s.owner.name + ' restarted web at Railway');
        expect(ActivityGroups.of('external_service.railway_action')).toBe('services');
        expect(ActivityGroups.of('external_service.railway_resize')).toBe('services');

        // The row is read again on its own a little later, whatever the account's sync does.
        Queue.assertPushed(RefreshRailwayService, 1);
        const job = Queue.pushed(RefreshRailwayService)[0] as RefreshRailwayService;
        expect([job.rowId, job.delaySeconds === null]).toEqual([s.row.id, false]);
        await job.handle();
        expect((await fresh(s.row)).details?.status).toBe('up');
        expect(s.railway.operations().slice(2)).toEqual(['RailwayProjectDetail', 'RailwayServiceMetrics']);
    });

    test('each action sends its mutation and leaves Railway as it said', async () => {
        const s = await setup();
        const building = s.railway.deploy('svc-web', 'env-shop-prod', 'BUILDING');
        const cases: [Row, string, Row, string, string][] = [
            [{ action: 'redeploy' }, 'RailwayRedeployService', { serviceId: 'svc-web', environmentId: 'env-shop-prod' }, 'Redeploying web.', 'redeployed web at Railway'],
            [{ action: 'deploy_latest' }, 'RailwayDeployLatest', { serviceId: 'svc-web', environmentId: 'env-shop-prod' }, 'Deploying the latest commit of web.', 'deployed the latest commit of web at Railway'],
            [{ action: 'rollback', deployment_id: 'dep-1' }, 'RailwayRollbackDeployment', { id: 'dep-1' }, 'Rolling back web.', 'rolled back web at Railway'],
            [{ action: 'cancel', deployment_id: building }, 'RailwayCancelDeployment', { id: building }, 'Cancelling the deploy of web.', 'cancelled a deploy of web at Railway'],
            [{ action: 'stop' }, 'RailwayStopDeployment', { id: 'dep-1' }, 'Stopping web.', 'stopped web at Railway'],
        ];

        for (const [body, operation, variables, toast, line] of cases) {
            const before = s.railway.calls.length;
            (await act(s, body)).assertSessionHasNoErrors().assertInertiaFlash('toast.message', toast);
            const sent = s.railway.calls.slice(before);
            expect(sent.map((call) => call.operation)).toEqual(['RailwayDeployments', operation]);
            expect(sent[1].variables).toEqual(variables);
            expect(await sentence('external_service.railway_action')).toBe(s.owner.name + ' ' + line);
        }

        const list = s.railway.deploymentsOf('svc-web', 'env-shop-prod');
        expect(list.map((deployment) => [deployment.status, deployment.from])).toEqual([
            ['BUILDING', 'dep-1'],
            ['BUILDING', null],
            ['BUILDING', building],
            ['REMOVED', null],
            ['SUCCESS', null],
        ]);
        expect(s.railway.deployments.get('dep-1')!.stopped).toBe(true);
        expect((await fresh(s.row)).details?.status).toBe('paused');
        expect(ActivityLine.describe(await Activity.query().where('action', 'external_service.railway_action').orderBy('id', 'desc').firstOrFail(), false).tone).toBe('warn');
        Queue.assertPushed(RefreshRailwayService, 5);
    });

    test('restart and stop need a running deployment, and say so', async () => {
        const cron = await setup('svc-cron', 'env-shop-prod', 'cron');
        (await act(cron, { action: 'restart' })).assertSessionHasErrors({ railway: 'cron has no running deployment at Railway.' });
        (await act(cron, { action: 'stop' })).assertSessionHasErrors({ railway: 'cron has no running deployment at Railway.' });
        (await act(cron, { action: 'redeploy' })).assertSessionHasErrors({ railway: 'cron hasn’t been deployed at Railway yet. Deploy the latest commit instead.' });

        const stopped = await setup('svc-mysql', 'env-blog-prod', 'MySQL');
        (await act(stopped, { action: 'restart' })).assertSessionHasErrors({ railway: 'MySQL is stopped. Redeploy it to start it again.' });
        (await act(stopped, { action: 'stop' })).assertSessionHasErrors({ railway: 'MySQL is stopped already.' });

        expect([...cron.railway.operations(), ...stopped.railway.operations()].every((operation) => operation === 'RailwayDeployments')).toBe(true);
        expect(await Activity.query().where('action', 'external_service.railway_action').count()).toBe(0);
        Queue.assertNotPushed(RefreshRailwayService);
    });

    test('a crashed deployment can be restarted', async () => {
        const s = await setup('svc-api', 'env-shop-prod', 'API');

        (await act(s, { action: 'restart' })).assertSessionHasNoErrors();

        expect(s.railway.deployments.get('dep-2')!.restarts).toBe(1);
    });

    test('roll back and cancel only take one of this service’s deployments, in a state that allows it', async () => {
        const s = await setup();
        s.railway.deploy('svc-web', 'env-shop-prod', 'SUCCESS');

        (await act(s, { action: 'rollback' })).assertSessionHasErrors({ deployment_id: 'Pick a deploy first.' });
        (await act(s, { action: 'rollback', deployment_id: 'dep-2' })).assertSessionHasErrors({ railway: 'Railway doesn’t list that deploy for web. Refresh and try again.' });
        (await act(s, { action: 'cancel', deployment_id: 'dep-5' })).assertSessionHasErrors({ railway: 'Railway doesn’t list that deploy for web. Refresh and try again.' });
        (await act(s, { action: 'cancel', deployment_id: 'dep-1' })).assertSessionHasErrors({ railway: 'That deploy of web isn’t queued or building any more.' });
        s.railway.deployments.get('dep-1')!.canRollback = false;
        (await act(s, { action: 'rollback', deployment_id: 'dep-1' })).assertSessionHasErrors({ railway: 'Railway can’t roll web back to that deploy. It may be older than your plan keeps.' });
        (await act(s, { action: 'reboot' })).assertSessionHasErrors('action');

        expect(mutations(s.railway)).toEqual([]);
        expect(s.railway.deployments.get('dep-2')!.status).toBe('CRASHED');
        expect(await Activity.query().where('action', 'external_service.railway_action').count()).toBe(0);
    });

    test('Railway’s refusal is shown in words, and a mutation that failed is never sent again', async () => {
        const s = await setup();

        s.railway.failNext('RailwayRestartDeployment', 200, { errors: [{ message: 'Not Authorized', extensions: { code: 'INTERNAL_SERVER_ERROR' } }], data: null });
        (await act(s, { action: 'restart' })).assertSessionHasErrors({ railway: MEMBER_REFUSED });

        s.railway.failNext('RailwayRestartDeployment', 500);
        (await act(s, { action: 'restart' })).assertSessionHasErrors({ railway: UNAVAILABLE });
        expect(s.railway.operations().filter((operation) => operation === 'RailwayRestartDeployment')).toHaveLength(2);

        // A query is tried again after a 500.
        s.railway.failNext('RailwayDeployments', 500);
        (await act(s, { action: 'restart' })).assertSessionHasNoErrors();
        expect(s.railway.operations().slice(-3)).toEqual(['RailwayDeployments', 'RailwayDeployments', 'RailwayRestartDeployment']);

        expect(s.railway.deployments.get('dep-1')!.restarts).toBe(1);
        expect(await Activity.query().where('action', 'external_service.railway_action').count()).toBe(1);

        // Refused because Railway turned the token down: its words, and the account is failing.
        s.railway.failNext('RailwayRestartDeployment', 200, NOT_AUTHORIZED).failNext('RailwayTokenContext', 200, NOT_AUTHORIZED);
        (await act(s, { action: 'restart' })).assertSessionHasErrors({ railway: REFUSED });
        expect((await Integration.query().find(s.integration.id))!.status).toBe(Integration.FAILING);
    });

    test('a change merges into the row as it is now, and a sync running meanwhile keeps it', async () => {
        const s = await setup();
        const stale = await fresh(s.row);
        await (await fresh(s.row)).forceFill({ details: { ...s.row.details, domains: ['shop.example.com'] } }).save();

        await RailwayActions.make().run(stale, 'restart');
        expect((await fresh(s.row)).details).toMatchObject({ status: 'pending', domains: ['shop.example.com'] });

        // Stopped while a sync reads Railway: the sync saves the metrics, not the status it read before.
        await s.row.forceFill({ details: { ...s.row.details, status: 'up' }, metrics: null }).save();
        const answer = s.railway.handle.bind(s.railway);
        s.railway.handle = async (request) => {
            if (String(request.data()?.query).includes('RailwayServiceMetrics')) await RailwayActions.make().run(await fresh(s.row), 'stop');
            return answer(request);
        };
        await RailwaySync.make().sync(s.integration);
        expect((await fresh(s.row)).toArray()).toMatchObject({ details: { status: 'paused' }, metrics: { cpu: 0.25 } });
    });

    test('an account Railway stopped taking is refused before Railway is asked', async () => {
        const s = await setup();
        await s.integration.forceFill({ status: Integration.FAILING }).save();

        (await act(s, { action: 'restart' })).assertSessionHasErrors({ railway: FAILING });
        (await resize(s, { vcpus: 2 })).assertSessionHasErrors({ railway: FAILING });
        (await logs(s, 'dep-1', 'deploy')).assertStatus(422).assertJsonPath('error', FAILING);

        expect(s.railway.calls).toEqual([]);
        Queue.assertNotPushed(RefreshRailwayService);
    });
});

describe('resources', () => {
    test('CPU and memory are set at Railway and the running service is redeployed to apply them', async () => {
        const s = await setup();

        (await resize(s, { vcpus: 2, memory_gb: 4 }))
            .assertSessionHasNoErrors()
            .assertInertiaFlash('toast.message', 'Changing web to 2 vCPU and 4 GB. Railway redeploys it to apply that.');

        expect(s.railway.operations()).toEqual(['RailwayLimits', 'RailwaySetLimits', 'RailwayDeployments', 'RailwayRedeployService']);
        expect(s.railway.calls[1].variables).toEqual({ input: { serviceId: 'svc-web', environmentId: 'env-shop-prod', vCPUs: 2, memoryGB: 4 } });
        expect(s.railway.instances.get('env-shop-prod:svc-web')!.limits).toEqual({ cpu: 2, memoryBytes: 4 * GIB });
        expect(s.railway.deploymentsOf('svc-web', 'env-shop-prod')[0]).toMatchObject({ status: 'BUILDING', from: 'dep-1' });
        expect((await fresh(s.row)).details?.status).toBe('pending');

        const activity = await Activity.query().where('action', 'external_service.railway_resize').sole();
        expect(activity.meta).toEqual({ from: { vcpus: 8, memory_gb: 8 }, to: { vcpus: 2, memory_gb: 4 } });
        expect(await ActivityLine.sentence(activity)).toBe(s.owner.name + ' changed web at Railway from 8 vCPU and 8 GB to 2 vCPU and 4 GB');
        Queue.assertPushed(RefreshRailwayService, 1);

        // The limits read for the page are read again after a change.
        expect(await RailwayActions.make().limits(s.row)).toEqual({ vcpus: 2, memoryGb: 4, override: true });
    });

    test('replicas are set with serviceInstanceUpdate, and a service with a volume runs one', async () => {
        const s = await setup();

        (await resize(s, { replicas: 3 })).assertSessionHasNoErrors().assertInertiaFlash('toast.message', 'Changing web to 3 replicas. Railway redeploys it to apply that.');
        expect(s.railway.operations()).toEqual(['RailwaySetReplicas', 'RailwayDeployments', 'RailwayRedeployService']);
        expect(s.railway.calls[0].variables).toEqual({ serviceId: 'svc-web', environmentId: 'env-shop-prod', numReplicas: 3 });
        expect(s.railway.instances.get('env-shop-prod:svc-web')!.replicas).toBe(3);
        expect((await fresh(s.row)).details?.replicas).toBe(3);
        expect(await sentence('external_service.railway_resize')).toBe(s.owner.name + ' changed web at Railway from 2 replicas to 3 replicas');

        const db = await setup('svc-db', 'env-shop-prod', 'Postgres', { volumes: [{ mountPath: '/var/lib/postgresql/data', sizeMb: 5000, usedMb: 812.5 }] });
        (await resize(db, { replicas: 2 })).assertSessionHasErrors({ replicas: 'Postgres has a volume, so Railway runs it as one replica.' });
        expect(db.railway.calls).toEqual([]);
        (await resize(db, { vcpus: 1, replicas: 1 })).assertSessionHasNoErrors();
        expect(db.railway.instances.get('env-shop-prod:svc-db')).toMatchObject({ replicas: 1, limits: { cpu: 1 } });
    });

    test('a stopped service keeps the change for its next deploy instead of starting again', async () => {
        const s = await setup('svc-mysql', 'env-blog-prod', 'MySQL');

        (await resize(s, { memory_gb: 0.5 })).assertSessionHasNoErrors().assertInertiaFlash('toast.message', 'Changed MySQL to 0.5 GB. It takes effect at its next deploy.');

        expect(s.railway.operations()).toEqual(['RailwayLimits', 'RailwaySetLimits', 'RailwayDeployments']);
        expect(s.railway.deploymentsOf('svc-mysql', 'env-blog-prod')).toHaveLength(1);
        expect((await fresh(s.row)).details?.status).toBe('up');
    });

    test('the request is checked: something to change, within broad bounds, not what it has', async () => {
        const s = await setup();

        (await resize(s, {})).assertSessionHasErrors({ railway: 'Pick the CPU, memory or replicas to change.' });
        (await resize(s, { vcpus: 0 })).assertSessionHasErrors({ vcpus: 'CPU is a number of vCPU from 0.1 to 32.' });
        (await resize(s, { vcpus: 'lots' })).assertSessionHasErrors('vcpus');
        (await resize(s, { memory_gb: 64 })).assertSessionHasErrors({ memory_gb: 'Memory is a number of GB from 0.1 to 32.' });
        (await resize(s, { replicas: 51 })).assertSessionHasErrors({ replicas: 'Replicas is a whole number from 1 to 50.' });
        (await resize(s, { replicas: 1.5 })).assertSessionHasErrors('replicas');
        expect(s.railway.calls).toEqual([]);

        (await resize(s, { vcpus: 8, memory_gb: 8 })).assertSessionHasErrors({ railway: 'That’s the size it has now.' });
        expect(s.railway.operations()).toEqual(['RailwayLimits']);
        expect(await Activity.query().where('action', 'external_service.railway_resize').count()).toBe(0);
    });

    test('Railway turning down the first change changes nothing; turning down a later one says what went through', async () => {
        const s = await setup();

        s.railway.failNext('RailwaySetLimits', 200, NOT_AUTHORIZED);
        (await resize(s, { vcpus: 2, replicas: 3 })).assertSessionHasErrors({ railway: MEMBER_REFUSED });
        // The token is checked: Railway still takes it, so it's the role.
        expect(s.railway.operations()).toEqual(['RailwayLimits', 'RailwaySetLimits', 'RailwayTokenContext']);
        expect(await Activity.query().where('action', 'external_service.railway_resize').count()).toBe(0);

        s.railway.failNext('RailwaySetReplicas', 200, { errors: [{ message: 'Replicas cannot be used with volumes' }], data: null });
        (await resize(s, { vcpus: 2, replicas: 3 })).assertSessionHasErrors({
            railway: 'Railway changed web to 2 vCPU but turned down the rest. Railway said: Replicas cannot be used with volumes.',
        });
        expect(s.railway.instances.get('env-shop-prod:svc-web')).toMatchObject({ replicas: 2, limits: { cpu: 2 } });
        // The limits read the first time are kept, and nothing is redeployed after a refusal.
        expect(s.railway.operations().slice(3)).toEqual(['RailwaySetLimits', 'RailwaySetReplicas']);
        expect(await sentence('external_service.railway_resize')).toBe(s.owner.name + ' changed web at Railway from 8 vCPU to 2 vCPU');

        s.railway.failNext('RailwayRedeployService', 500);
        (await resize(s, { vcpus: 4 })).assertSessionHasErrors({
            railway: 'Changed web to 4 vCPU, but Railway didn’t redeploy it, so it takes effect at its next deploy. ' + UNAVAILABLE,
        });
        expect(s.railway.operations().filter((operation) => operation === 'RailwayRedeployService')).toHaveLength(1);
    });
});

describe('logs', () => {
    test('a deployment’s log comes back as its lines, without escape codes or anything else, never cached', async () => {
        const s = await setup();
        s.railway.log('dep-1', 'deploy', [
            '\u001b[32mready\u001b[0m on port 8080',
            { message: '\u001b]8;;https://example.com\u0007link\u001b]8;;\u0007 and a bell\u0007', severity: 'ERROR' },
        ]);
        s.railway.log('dep-1', 'build', ['#1 [internal] load build definition']);

        const response = (await logs(s, 'dep-1', 'deploy')).assertOk().assertHeader('Cache-Control', 'no-store, private');
        expect(response.json()).toEqual({
            kind: 'deploy',
            deploymentId: 'dep-1',
            lines: [
                { timestamp: '2026-12-01T12:00:00.000Z', message: 'ready on port 8080', severity: 'info' },
                { timestamp: '2026-12-01T12:00:01.000Z', message: 'link and a bell', severity: 'error' },
            ],
        });
        expect(s.railway.calls.at(-1)).toMatchObject({ operation: 'RailwayDeploymentLogs', variables: { deploymentId: 'dep-1', limit: 300 } });

        expect((await logs(s, 'dep-1', 'build')).assertOk().json('lines')).toEqual([{ timestamp: '2026-12-01T12:00:00.000Z', message: '#1 [internal] load build definition', severity: 'info' }]);
        expect(s.railway.calls.at(-1)?.operation).toBe('RailwayBuildLogs');
        // The deployments were read once and kept.
        expect(s.railway.operations().filter((operation) => operation === 'RailwayDeployments')).toHaveLength(1);
    });

    test('only the last 300 lines come back', async () => {
        const s = await setup();
        s.railway.log('dep-1', 'deploy', Array.from({ length: 320 }, (_, i) => `line ${i}`));

        const lines = (await logs(s, 'dep-1', 'deploy')).assertOk().json('lines') as Row[];

        expect(lines).toHaveLength(300);
        expect(lines[0].message).toBe('line 20');
    });

    test('a deployment that isn’t the service’s is not found, and the kind is checked', async () => {
        const s = await setup();

        (await logs(s, 'dep-2', 'deploy')).assertNotFound();
        (await logs(s, 'dep-nope', 'build')).assertNotFound();
        (await logs(s, 'dep-1', 'everything')).assertStatus(422);
        expect(s.railway.operations().filter((operation) => operation.endsWith('Logs'))).toEqual([]);

        // One deployed since the list was kept is found by reading it again.
        await RailwayActions.make().deployments(s.row);
        const newer = s.railway.deploy('svc-web', 'env-shop-prod', 'BUILDING');
        s.railway.log(newer, 'build', ['compiling']);
        expect((await logs(s, newer, 'build')).assertOk().json('lines.0.message')).toBe('compiling');

        s.railway.failNext('RailwayBuildLogs', 400, { errors: [{ message: 'Logs are not available' }] });
        (await logs(s, newer, 'build')).assertStatus(422).assertJsonPath('error', 'Railway said: Logs are not available.');
    });
});

describe('permissions', () => {
    test('a viewer sees the service but can’t act on it, change it or read its logs', async () => {
        const s = await setup();
        const viewer = await UserFactory.new().create();
        await s.workspace.members().attach(viewer, { role: 'viewer' });

        (await act(s, { action: 'restart' }, viewer)).assertForbidden();
        (await resize(s, { vcpus: 2 }, viewer)).assertForbidden();
        (await logs(s, 'dep-1', 'deploy', viewer)).assertForbidden();
        expect(s.railway.calls).toEqual([]);

        const show = (await actingAs(viewer).get(page(s))).assertOk();
        const railway = (await deferredOnly(viewer, page(s), show)).railway as Row;
        expect(railway.can).toEqual({ manage: false });
    });

    test('another workspace’s service, or one not imported from Railway, is not found', async () => {
        const s = await setup();
        const other = await WorkspaceFactory.new().create();
        const stranger = await ownerOf(other);
        const elsewhere = { ...s, workspace: other };

        (await act(elsewhere, { action: 'restart' }, stranger)).assertNotFound();
        (await resize(elsewhere, { vcpus: 2 }, stranger)).assertNotFound();
        (await logs(elsewhere, 'dep-1', 'deploy', stranger)).assertNotFound();

        const plain = await ExternalService.forceCreate({ workspace_id: s.workspace.id, name: 'Bucket', kind: 'storage' });
        const local = { ...s, service: plain };
        (await act(local, { action: 'restart' })).assertNotFound();
        (await resize(local, { vcpus: 2 })).assertNotFound();
        (await logs(local, 'dep-1', 'deploy')).assertNotFound();

        expect(s.railway.calls).toEqual([]);
    });

    test('the account says it can manage imported services', () => {
        expect(Capability.ManageServices.toArray()).toEqual({
            key: 'manage_services',
            label: 'Restart, redeploy and resize',
            description: 'Restarts, redeploys, rolls back and stops an imported service, and changes its CPU, memory and replicas.',
        });
    });
});

describe('the service page', () => {
    test('a Railway service gets where it is, its limits and deployments deferred, and its history when asked', async () => {
        const s = await setup();
        s.railway.instances.get('env-shop-prod:svc-web')!.limits = { cpu: 2, memoryBytes: 4 * GIB };
        const building = s.railway.deploy('svc-web', 'env-shop-prod', 'BUILDING');

        const show = (await actingAs(s.owner).get(page(s))).assertOk();
        const inertia = show.inertiaPage() as { props: Row; deferredProps?: Record<string, string[]> };
        expect(inertia.props.railwayRange).toBe('24h');
        expect(inertia.props).not.toHaveProperty('railway');
        expect(inertia.props).not.toHaveProperty('railwayHistory');
        expect(inertia.deferredProps).toMatchObject({ default: expect.arrayContaining(['railway']), 'railway-deployments': ['railwayDeployments'], 'railway-limits': ['railwayLimits'] });
        expect(s.railway.calls).toEqual([]);

        const deferred = await deferredOnly(s.owner, page(s), show);
        expect(deferred.railway).toEqual({
            project: { id: 'prj-shop', name: 'shop' },
            environment: { id: 'env-shop-prod', name: 'production' },
            service: { id: 'svc-web', name: 'web' },
            dashboard: 'https://railway.com/project/prj-shop/service/svc-web?environmentId=env-shop-prod',
            integration: { id: s.integration.id, label: 'Acme', href: s.workspace.url('/integrations/' + s.integration.id), failing: false },
            details: s.row.details,
            metrics: s.row.metrics,
            cost: s.row.cost,
            syncedAt: '2026-12-05T21:10:00+00:00',
            syncError: null,
            can: { manage: true },
        });
        expect(deferred.railwayLimits).toEqual({ limits: { vcpus: 2, memoryGb: 4, override: true }, error: null });
        expect(deferred.railwayDeployments).toEqual({
            list: [
                {
                    id: building,
                    status: 'BUILDING',
                    state: 'pending',
                    createdAt: s.railway.deployments.get(building)!.createdAt,
                    commit: { hash: s.railway.deployments.get(building)!.meta.commitHash, message: `Change ${building.slice(4)}` },
                    canRollback: false,
                    canCancel: true,
                    stopped: false,
                    current: false,
                },
                {
                    id: 'dep-1',
                    status: 'SUCCESS',
                    state: 'up',
                    createdAt: '2026-12-01T10:01:00.000Z',
                    commit: { hash: '1'.padStart(40, 'c'), message: 'Change 1' },
                    canRollback: true,
                    canCancel: false,
                    stopped: false,
                    current: true,
                },
            ],
            error: null,
        });

        s.railway.metrics('svc-web', 'env-shop-prod', { CPU_USAGE: 0.5 });
        const history = (await partial(s.owner, page(s) + '?range=7d', ['railwayHistory'])).railwayHistory as Row;
        expect(history.range).toBe('7d');
        expect(history.error).toBeNull();
        expect((history.points as Row[]).at(-1)).toMatchObject({ cpu: 0.5, cpuLimit: 8 });
        expect(s.railway.calls.at(-1)).toMatchObject({ operation: 'RailwayServiceMetrics', variables: { serviceId: 'svc-web', sampleRateSeconds: 3600 } });

        expect((await partial(s.owner, page(s) + '?range=forever', ['railwayHistory', 'railwayRange'])).railwayRange).toBe('24h');
    });

    test('an open page polls without asking Railway; deployments are kept five minutes, 30 seconds while one deploys, and limits ten', async () => {
        const s = await setup();
        await deferredOnly(s.owner, page(s), (await actingAs(s.owner).get(page(s))).assertOk());
        expect(s.railway.operations().sort()).toEqual(['RailwayDeployments', 'RailwayLimits']);

        for (let i = 0; i < 4; i++) {
            travel(1).minutes();
            await partial(s.owner, page(s), ['service', 'railway']);
        }
        await partial(s.owner, page(s), ['railwayDeployments', 'railwayLimits']);
        expect(s.railway.calls).toHaveLength(2);

        s.railway.deploy('svc-web', 'env-shop-prod', 'BUILDING');
        travel(2).minutes();
        await partial(s.owner, page(s), ['railwayDeployments', 'railwayLimits']);
        travel(31).seconds();
        await partial(s.owner, page(s), ['railwayDeployments']);
        expect(s.railway.operations()).toEqual(['RailwayDeployments', 'RailwayLimits', 'RailwayDeployments', 'RailwayDeployments']);
    });

    test('Railway failing lands in the props’ errors, not the page', async () => {
        const s = await setup();
        await s.integration.forceFill({ status: Integration.FAILING }).save();

        const show = (await actingAs(s.owner).get(page(s))).assertOk();
        const deferred = await deferredOnly(s.owner, page(s), show);
        expect(deferred.railway).toMatchObject({ integration: { failing: true } });
        expect(deferred.railwayLimits).toEqual({ limits: null, error: FAILING });
        expect(deferred.railwayDeployments).toEqual({ list: [], error: FAILING });
        expect((await partial(s.owner, page(s), ['railwayHistory'])).railwayHistory).toEqual({ range: '24h', points: [], error: FAILING });
        expect(s.railway.calls).toEqual([]);

        await s.integration.forceFill({ status: Integration.CONNECTED }).save();
        s.railway.failNext('RailwayDeployments', 200, { errors: [{ message: 'Not Authorized' }], data: null });
        const again = await deferredOnly(s.owner, page(s), (await actingAs(s.owner).get(page(s))).assertOk());
        expect(again.railwayDeployments).toEqual({ list: [], error: 'Railway says this token can’t reach that. Use an account token, or a workspace token that can see it.' });
    });

    test('any other external service gets null for every Railway prop', async () => {
        const s = await setup();
        const plain = await ExternalService.forceCreate({ workspace_id: s.workspace.id, name: 'Bucket', kind: 'storage' });

        const show = (await actingAs(s.owner).get(s.workspace.url('/external-services/' + plain.id))).assertOk();
        const props = show.inertiaProps() as Row;

        expect([props.railway, props.railwayDeployments, props.railwayHistory, props.railwayRange]).toEqual([null, null, null, null]);
        expect((show.inertiaPage() as { deferredProps?: Record<string, string[]> }).deferredProps?.['railway-deployments']).toBeUndefined();
    });

    test('the token never reaches the page, its props, the logs or the activity log', async () => {
        const s = await setup();
        s.railway.log('dep-1', 'deploy', ['hello']);
        (await act(s, { action: 'restart' })).assertSessionHasNoErrors();
        (await resize(s, { replicas: 3 })).assertSessionHasNoErrors();

        const show = (await actingAs(s.owner).get(page(s))).assertOk();
        const texts = [
            show.getContent(),
            JSON.stringify(await deferredOnly(s.owner, page(s), show)),
            JSON.stringify(await partial(s.owner, page(s), ['railwayHistory'])),
            (await logs(s, 'dep-1', 'deploy')).assertOk().getContent(),
            JSON.stringify(await Activity.query().get()),
            JSON.stringify(await RailwayService.query().get()),
        ];
        for (const text of texts) expect(text).not.toContain(FakeRailway.TOKEN);
    });
});
