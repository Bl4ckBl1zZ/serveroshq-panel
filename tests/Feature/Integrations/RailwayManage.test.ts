/** Managing a service imported from Railway from its page: actions, resources, deployments, logs and what the page gets. */
import { beforeEach, describe, expect, test } from 'vitest';
import { RefreshRailwayService } from '@/server/jobs/RefreshRailwayService';
import { SyncRailwayServices } from '@/server/jobs/SyncRailwayServices';
import { app } from '@/server/laravel/container';
import { Activity } from '@/server/models/Activity';
import { ExternalService } from '@/server/models/ExternalService';
import { Integration } from '@/server/models/Integration';
import type { RailwayService } from '@/server/models/RailwayService';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Queue } from '@/server/queue';
import { ActivityGroups } from '@/server/support/Activity/ActivityGroups';
import { ActivityLine } from '@/server/support/Activity/ActivityLine';
import { RailwayActions } from '@/server/support/Integrations/Railway/RailwayActions';
import { RailwaySync } from '@/server/support/Integrations/Railway/RailwaySync';
import { UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, travel, travelTo, type TestResponse } from '@tests/harness';
import { FakeRailway } from '@tests/Support/FakeRailway';
import { deferredOnly } from './devnet.helpers';
import { FAILING, fresh, NOT_AUTHORIZED, ownerOf, REFUSED, ROLE_REFUSED, rwAccount, rwImported, rwPartial, type Row, UNAVAILABLE, UNREACHABLE } from './railway.helpers';

const GIB = 1024 ** 3;
const METRICS = { cpu: 0.25, cpuLimit: 8, memoryGb: 0.5, memoryLimitGb: 8, diskGb: null, networkRxGb: 0.002, networkTxGb: 0.004, at: '2026-12-05T21:10:00+00:00' };

beforeEach(() => {
    app.instance('sleep', { usleep: () => undefined });
    travelTo('2026-12-05T21:10:00Z');
    Queue.fake();
});

interface Setup {
    railway: FakeRailway;
    workspace: Workspace;
    owner: User;
    integration: Integration;
    service: ExternalService;
    row: RailwayService;
}

/** A service of shop's production imported into a new workspace, as an import and a sync leave it. */
async function setup(serviceId = 'svc-web', row: Row = {}): Promise<Setup> {
    const railway = FakeRailway.install();
    const workspace = await WorkspaceFactory.new().create();
    const integration = await rwAccount(workspace);
    const imported = await rwImported(railway, integration, serviceId, 'env-shop-prod', { metrics: METRICS, cost: { amount: 7.5, at: METRICS.at, period: null }, ...row });

    return { railway, workspace, owner: await ownerOf(workspace), integration, ...imported };
}

const page = (s: Setup): string => s.workspace.url('/external-services/' + s.service.id);

const act = (s: Setup, body: Row): Promise<TestResponse> => actingAs(s.owner).from(page(s)).post(page(s) + '/railway/actions', body);

const resize = (s: Setup, body: Row): Promise<TestResponse> => actingAs(s.owner).from(page(s)).put(page(s) + '/railway/resources', body);

const logs = (s: Setup, deploymentId: string, kind: string): Promise<TestResponse> => actingAs(s.owner).getJson(page(s) + `/railway/deployments/${deploymentId}/logs?kind=${kind}`);

const changes = (railway: FakeRailway) => railway.calls.filter((call) => !['RailwayDeployments', 'RailwayLimits'].includes(call.operation));

const lastActivity = (action: string): Promise<Activity> => Activity.query().where('action', action).orderBy('id', 'desc').firstOrFail();

describe('actions', () => {
    test('restart restarts the running deployment, shows the service pending, records it, and a job of its own reads it again soon', async () => {
        const s = await setup();
        // The account's sync is waiting, and holds its lock.
        await SyncRailwayServices.dispatch(s.integration.id);

        (await act(s, { action: 'restart' })).assertSessionHasNoErrors().assertRedirect(page(s)).assertInertiaFlash('toast.message', 'Restarting web.');

        expect(s.railway.calls.map((call) => [call.operation, call.variables])).toEqual([
            ['RailwayDeployments', { projectId: 'prj-shop', environmentId: 'env-shop-prod', serviceId: 'svc-web' }],
            ['RailwayRestartDeployment', { id: 'dep-1' }],
        ]);
        expect((await fresh(s.row)).details?.status).toBe('pending');
        const activity = await Activity.query().where('action', 'external_service.railway_action').sole();
        expect(activity.meta).toEqual({ action: 'restart' });
        expect(await ActivityLine.sentence(activity)).toBe(s.owner.name + ' restarted web at Railway');
        expect([ActivityGroups.of('external_service.railway_action'), ActivityGroups.of('external_service.railway_resize')]).toEqual(['services', 'services']);

        const [job] = Queue.pushed(RefreshRailwayService) as RefreshRailwayService[];
        expect([Queue.pushed(RefreshRailwayService).length, job.rowId, job.delaySeconds === null]).toEqual([1, s.row.id, false]);
        await job.handle();
        expect((await fresh(s.row)).details?.status).toBe('up');
        expect(s.railway.operations().slice(2)).toEqual(['RailwayProjectDetail', 'RailwayServiceMetrics']);
    });

    test.each<[string, string, Row, string, Row, string, string, string]>([
        ['redeploy', 'svc-web', { action: 'redeploy' }, 'RailwayRedeployService', { serviceId: 'svc-web', environmentId: 'env-shop-prod' }, 'Redeploying web.', 'redeployed web at Railway', 'pending'],
        ['deploy_latest', 'svc-web', { action: 'deploy_latest' }, 'RailwayDeployLatest', { serviceId: 'svc-web', environmentId: 'env-shop-prod' }, 'Deploying the latest commit of web.', 'deployed the latest commit of web at Railway', 'pending'],
        ['rollback', 'svc-web', { action: 'rollback', deployment_id: 'dep-1' }, 'RailwayRollbackDeployment', { id: 'dep-1' }, 'Rolling back web.', 'rolled back web at Railway', 'pending'],
        ['cancel', 'svc-web', { action: 'cancel', deployment_id: 'dep-7' }, 'RailwayCancelDeployment', { id: 'dep-7' }, 'Cancelling the deploy of web.', 'cancelled a deploy of web at Railway', 'up'],
        ['stop', 'svc-web', { action: 'stop' }, 'RailwayStopDeployment', { id: 'dep-1' }, 'Stopping web.', 'stopped web at Railway', 'paused'],
        ['restart a crashed one', 'svc-api', { action: 'restart' }, 'RailwayRestartDeployment', { id: 'dep-2' }, 'Restarting API.', 'restarted API at Railway', 'pending'],
    ])('%s sends its mutation, says so, records it and reads the service again', async (_, serviceId, body, operation, variables, toast, line, status) => {
        const s = await setup(serviceId);
        s.railway.deploy(serviceId, 'env-shop-prod', 'BUILDING');

        (await act(s, body)).assertSessionHasNoErrors().assertInertiaFlash('toast.message', toast);

        expect(s.railway.calls.map((call) => [call.operation, call.variables]).slice(1)).toEqual([[operation, variables]]);
        expect(await ActivityLine.sentence(await lastActivity('external_service.railway_action'))).toBe(s.owner.name + ' ' + line);
        expect((await fresh(s.row)).details?.status).toBe(status);
        Queue.assertPushed(RefreshRailwayService, 1);
    });

    test.each<[string, string, string, string]>([
        ['svc-cron', 'restart', 'never ran', 'cron has no running deployment at Railway.'],
        ['svc-cron', 'stop', 'never ran', 'cron has no running deployment at Railway.'],
        ['svc-cron', 'redeploy', 'never ran', 'cron hasn’t been deployed at Railway yet. Deploy the latest commit instead.'],
        ['svc-web', 'restart', 'is stopped', 'web is stopped. Redeploy it to start it again.'],
        ['svc-web', 'stop', 'is stopped', 'web is stopped already.'],
    ])('%s %s is refused when it %s', async (serviceId, action, _, message) => {
        const s = await setup(serviceId);
        s.railway.deployments.get('dep-1')!.stopped = true;

        (await act(s, { action })).assertSessionHasErrors({ railway: message });

        expect(changes(s.railway)).toEqual([]);
        expect(await Activity.query().where('action', 'external_service.railway_action').count()).toBe(0);
        Queue.assertNotPushed(RefreshRailwayService);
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

        expect(changes(s.railway)).toEqual([]);
        expect(await Activity.query().where('action', 'external_service.railway_action').count()).toBe(0);
    });

    test('a refusal is the token’s role while Railway still takes the token, else the account is failing', async () => {
        const s = await setup();

        s.railway.failNext('RailwayRestartDeployment', 200, NOT_AUTHORIZED);
        (await act(s, { action: 'restart' })).assertSessionHasErrors({ railway: ROLE_REFUSED });
        expect(s.railway.operations()).toEqual(['RailwayDeployments', 'RailwayRestartDeployment', 'RailwayTokenContext']);
        expect((await fresh(s.row)).details?.status).toBe('up');

        s.railway.failNext('RailwayRestartDeployment', 200, NOT_AUTHORIZED).failNext('RailwayTokenContext', 200, NOT_AUTHORIZED);
        (await act(s, { action: 'restart' })).assertSessionHasErrors({ railway: REFUSED });
        expect((await Integration.query().find(s.integration.id))!.status).toBe(Integration.FAILING);
    });

    test('a change merges into the row as it is now, and a sync running meanwhile can’t overwrite it', async () => {
        const s = await setup();
        const stale = await fresh(s.row);
        await (await fresh(s.row)).forceFill({ details: { ...s.row.details, domains: ['shop.example.com'] } }).save();

        await RailwayActions.make().run(stale, 'restart');
        expect((await fresh(s.row)).details).toMatchObject({ status: 'pending', domains: ['shop.example.com'] });

        // Stopped while a sync reads Railway: the sync saves the metrics, not the status it read before.
        await (await fresh(s.row)).forceFill({ details: { ...s.row.details, status: 'up' }, metrics: null }).save();
        const answer = s.railway.handle.bind(s.railway);
        s.railway.handle = async (request) => {
            if (String(request.data()?.query).includes('RailwayServiceMetrics')) await RailwayActions.make().run(await fresh(s.row), 'stop');
            return answer(request);
        };
        await RailwaySync.make().sync(s.integration);
        expect((await fresh(s.row)).toArray()).toMatchObject({ details: { status: 'paused' }, metrics: { cpu: 0.25 } });
    });
});

describe('resources', () => {
    test('CPU and memory are set at Railway and the running service is redeployed to apply them', async () => {
        const s = await setup();

        (await resize(s, { vcpus: 2, memory_gb: 4 })).assertSessionHasNoErrors().assertInertiaFlash('toast.message', 'Changing web to 2 vCPU and 4 GB. Railway redeploys it to apply that.');

        expect(s.railway.operations()).toEqual(['RailwayLimits', 'RailwaySetLimits', 'RailwayDeployments', 'RailwayRedeployService']);
        expect(s.railway.calls[1].variables).toEqual({ input: { serviceId: 'svc-web', environmentId: 'env-shop-prod', vCPUs: 2, memoryGB: 4 } });
        expect((await fresh(s.row)).details?.status).toBe('pending');
        const activity = await Activity.query().where('action', 'external_service.railway_resize').sole();
        expect(activity.meta).toEqual({ from: { vcpus: 8, memory_gb: 8 }, to: { vcpus: 2, memory_gb: 4 } });
        expect(await ActivityLine.sentence(activity)).toBe(s.owner.name + ' changed web at Railway from 8 vCPU and 8 GB to 2 vCPU and 4 GB');
        Queue.assertPushed(RefreshRailwayService, 1);
        // The limits kept for the page are read again after a change.
        expect(await RailwayActions.make().limits(s.row)).toEqual({ vcpus: 2, memoryGb: 4, override: true });
    });

    test('replicas are set with serviceInstanceUpdate, and a service with a volume runs one', async () => {
        const s = await setup();

        (await resize(s, { replicas: 3 })).assertSessionHasNoErrors().assertInertiaFlash('toast.message', 'Changing web to 3 replicas. Railway redeploys it to apply that.');
        expect(s.railway.calls.map((call) => [call.operation, call.variables]).slice(0, 1)).toEqual([['RailwaySetReplicas', { serviceId: 'svc-web', environmentId: 'env-shop-prod', numReplicas: 3 }]]);
        expect((await fresh(s.row)).details?.replicas).toBe(3);
        expect(await ActivityLine.sentence(await lastActivity('external_service.railway_resize'))).toBe(s.owner.name + ' changed web at Railway from 2 replicas to 3 replicas');

        const db = await setup('svc-db', { details: { status: 'up', volumes: [{ mountPath: '/var/lib/postgresql/data', sizeMb: 5000, usedMb: 812.5 }] } });
        (await resize(db, { replicas: 2 })).assertSessionHasErrors({ replicas: 'Postgres has a volume, so Railway runs it as one replica.' });
        expect(db.railway.calls).toEqual([]);
        (await resize(db, { vcpus: 1, replicas: 1 })).assertSessionHasNoErrors();
        expect(db.railway.instances.get('env-shop-prod:svc-db')).toMatchObject({ replicas: 1, limits: { cpu: 1 } });
    });

    test('a stopped service keeps the change for its next deploy instead of starting again', async () => {
        const s = await setup();
        s.railway.deployments.get('dep-1')!.stopped = true;

        (await resize(s, { memory_gb: 0.5 })).assertSessionHasNoErrors().assertInertiaFlash('toast.message', 'Changed web to 0.5 GB. It takes effect at its next deploy.');

        expect(s.railway.operations()).toEqual(['RailwayLimits', 'RailwaySetLimits', 'RailwayDeployments']);
        expect((await fresh(s.row)).details?.status).toBe('up');
    });

    test.each<[Row, string, string | null]>([
        [{}, 'railway', 'Pick the CPU, memory or replicas to change.'],
        [{ vcpus: 0 }, 'vcpus', 'CPU is a number of vCPU from 0.1 to 32.'],
        [{ vcpus: 'lots' }, 'vcpus', null],
        [{ memory_gb: 64 }, 'memory_gb', 'Memory is a number of GB from 0.1 to 32.'],
        [{ replicas: 51 }, 'replicas', 'Replicas is a whole number from 1 to 50.'],
        [{ replicas: 1.5 }, 'replicas', null],
        [{ vcpus: 8, memory_gb: 8 }, 'railway', 'That’s the size it has now.'],
    ])('a resize of %j is turned away', async (body, key, message) => {
        const s = await setup();

        (await resize(s, body)).assertSessionHasErrors(message === null ? key : { [key]: message });

        expect(changes(s.railway)).toEqual([]);
        expect(await Activity.query().where('action', 'external_service.railway_resize').count()).toBe(0);
    });

    test('Railway turning down a later change says what went through, and a redeploy that fails says the change waits', async () => {
        const s = await setup();

        s.railway.failNext('RailwaySetReplicas', 200, { errors: [{ message: 'Replicas cannot be used with volumes' }], data: null });
        (await resize(s, { vcpus: 2, replicas: 3 })).assertSessionHasErrors({ railway: 'Railway changed web to 2 vCPU but turned down the rest. Railway said: Replicas cannot be used with volumes.' });
        // Nothing is redeployed after a refusal.
        expect(s.railway.operations()).toEqual(['RailwayLimits', 'RailwaySetLimits', 'RailwaySetReplicas']);
        expect(await ActivityLine.sentence(await lastActivity('external_service.railway_resize'))).toBe(s.owner.name + ' changed web at Railway from 8 vCPU to 2 vCPU');

        s.railway.failNext('RailwayRedeployService', 500);
        (await resize(s, { vcpus: 4 })).assertSessionHasErrors({ railway: 'Changed web to 4 vCPU, but Railway didn’t redeploy it, so it takes effect at its next deploy. ' + UNAVAILABLE });
    });
});

describe('logs', () => {
    test('a deployment’s log is its last 300 lines, without escape codes, never cached', async () => {
        const s = await setup();
        s.railway.log('dep-1', 'deploy', ['\u001b[32mready\u001b[0m on port 8080', { message: '\u001b]8;;https://example.com\u0007link\u001b]8;;\u0007 and a bell\u0007', severity: 'ERROR' }]);
        s.railway.log('dep-1', 'build', Array.from({ length: 320 }, (_, i) => `line ${i}`));

        expect((await logs(s, 'dep-1', 'deploy')).assertOk().assertHeader('Cache-Control', 'no-store, private').json()).toEqual({
            kind: 'deploy',
            deploymentId: 'dep-1',
            lines: [
                { timestamp: '2026-12-01T12:00:00.000Z', message: 'ready on port 8080', severity: 'info' },
                { timestamp: '2026-12-01T12:00:01.000Z', message: 'link and a bell', severity: 'error' },
            ],
        });
        expect(s.railway.calls.at(-1)).toMatchObject({ operation: 'RailwayDeploymentLogs', variables: { deploymentId: 'dep-1', limit: 300 } });

        const build = (await logs(s, 'dep-1', 'build')).assertOk().json('lines') as Row[];
        expect([build.length, build[0].message, s.railway.calls.at(-1)?.operation]).toEqual([300, 'line 20', 'RailwayBuildLogs']);
        // The deployments were read once and kept.
        expect(s.railway.operations().filter((operation) => operation === 'RailwayDeployments')).toHaveLength(1);
    });

    test('a deployment that isn’t the service’s is not found, the kind is checked, and a newer one is found by reading again', async () => {
        const s = await setup();

        (await logs(s, 'dep-2', 'deploy')).assertNotFound();
        (await logs(s, 'dep-nope', 'build')).assertNotFound();
        (await logs(s, 'dep-1', 'everything')).assertStatus(422);
        expect(s.railway.operations().filter((operation) => operation.endsWith('Logs'))).toEqual([]);

        const newer = s.railway.deploy('svc-web', 'env-shop-prod', 'BUILDING');
        s.railway.log(newer, 'build', ['compiling']);
        expect((await logs(s, newer, 'build')).assertOk().json('lines.0.message')).toBe('compiling');

        s.railway.failNext('RailwayBuildLogs', 400, { errors: [{ message: 'Logs are not available' }] });
        (await logs(s, newer, 'build')).assertStatus(422).assertJsonPath('error', 'Railway said: Logs are not available.');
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
            project: { id: 'prj-shop', name: 'shop' }, environment: { id: 'env-shop-prod', name: 'production' }, service: { id: 'svc-web', name: 'web' },
            dashboard: 'https://railway.com/project/prj-shop/service/svc-web?environmentId=env-shop-prod',
            integration: { id: s.integration.id, label: 'Acme', href: s.workspace.url('/integrations/' + s.integration.id), failing: false },
            details: s.row.details, metrics: METRICS, cost: { amount: 7.5, at: METRICS.at, period: null },
            syncedAt: '2026-12-05T21:10:00+00:00', syncError: null, can: { manage: true },
        });
        expect(deferred.railwayLimits).toEqual({ limits: { vcpus: 2, memoryGb: 4, override: true }, error: null });
        const commit = (id: string) => ({ hash: s.railway.deployments.get(id)!.meta.commitHash, message: `Change ${id.slice(4)}` });
        expect(deferred.railwayDeployments).toEqual({
            list: [
                { id: building, status: 'BUILDING', state: 'pending', createdAt: '2026-12-01T10:07:00.000Z', commit: commit(building), canRollback: false, canCancel: true, stopped: false, current: false },
                { id: 'dep-1', status: 'SUCCESS', state: 'up', createdAt: '2026-12-01T10:01:00.000Z', commit: commit('dep-1'), canRollback: true, canCancel: false, stopped: false, current: true },
            ],
            error: null,
        });

        const history = (await rwPartial(s.owner, page(s) + '?range=7d', ['railwayHistory'])).railwayHistory as Row;
        expect([history.range, history.error, (history.points as Row[]).at(-1)]).toMatchObject(['7d', null, { cpu: 0.25, cpuLimit: 8 }]);
        expect(s.railway.calls.at(-1)).toMatchObject({ operation: 'RailwayServiceMetrics', variables: { serviceId: 'svc-web', sampleRateSeconds: 3600 } });
        expect((await rwPartial(s.owner, page(s) + '?range=forever', ['railwayHistory', 'railwayRange'])).railwayRange).toBe('24h');

        const viewer = await UserFactory.new().create();
        await s.workspace.members().attach(viewer, { role: 'viewer' });
        expect(((await deferredOnly(viewer, page(s), (await actingAs(viewer).get(page(s))).assertOk())).railway as Row).can).toEqual({ manage: false });
    });

    test('an open page polls without asking Railway; deployments are kept five minutes, 30 seconds while one deploys, and limits ten', async () => {
        const s = await setup();
        await deferredOnly(s.owner, page(s), (await actingAs(s.owner).get(page(s))).assertOk());
        expect(s.railway.operations().sort()).toEqual(['RailwayDeployments', 'RailwayLimits']);

        for (let i = 0; i < 4; i++) {
            travel(1).minutes();
            await rwPartial(s.owner, page(s), ['service', 'railway']);
        }
        await rwPartial(s.owner, page(s), ['railwayDeployments', 'railwayLimits']);
        expect(s.railway.calls).toHaveLength(2);

        s.railway.deploy('svc-web', 'env-shop-prod', 'BUILDING');
        travel(2).minutes();
        await rwPartial(s.owner, page(s), ['railwayDeployments', 'railwayLimits']);
        travel(31).seconds();
        await rwPartial(s.owner, page(s), ['railwayDeployments']);
        expect(s.railway.operations()).toEqual(['RailwayDeployments', 'RailwayLimits', 'RailwayDeployments', 'RailwayDeployments']);
    });

    test('Railway failing lands in the props’ errors, not the page', async () => {
        const s = await setup();
        await s.integration.forceFill({ status: Integration.FAILING }).save();

        const deferred = await deferredOnly(s.owner, page(s), (await actingAs(s.owner).get(page(s))).assertOk());
        expect(deferred.railway).toMatchObject({ integration: { failing: true } });
        expect([deferred.railwayLimits, deferred.railwayDeployments]).toEqual([
            { limits: null, error: FAILING },
            { list: [], error: FAILING },
        ]);
        expect((await rwPartial(s.owner, page(s), ['railwayHistory'])).railwayHistory).toEqual({ range: '24h', points: [], error: FAILING });
        expect(s.railway.calls).toEqual([]);

        await s.integration.forceFill({ status: Integration.CONNECTED }).save();
        s.railway.failNext('RailwayDeployments', 200, NOT_AUTHORIZED);
        expect((await deferredOnly(s.owner, page(s), (await actingAs(s.owner).get(page(s))).assertOk())).railwayDeployments).toEqual({ list: [], error: UNREACHABLE });
    });

    test('any other external service gets null for every Railway prop', async () => {
        const s = await setup();
        const plain = await ExternalService.forceCreate({ workspace_id: s.workspace.id, name: 'Bucket', kind: 'storage' });

        const show = (await actingAs(s.owner).get(s.workspace.url('/external-services/' + plain.id))).assertOk();
        const props = show.inertiaProps() as Row;

        expect([props.railway, props.railwayDeployments, props.railwayHistory, props.railwayRange]).toEqual([null, null, null, null]);
        expect((show.inertiaPage() as { deferredProps?: Record<string, string[]> }).deferredProps?.['railway-deployments']).toBeUndefined();
    });
});
