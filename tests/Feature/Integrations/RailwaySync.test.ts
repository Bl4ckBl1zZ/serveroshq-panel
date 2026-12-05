import { beforeEach, describe, expect, test } from 'vitest';
import { artisan } from '@/server/console/kernel';
import { app } from '@/server/laravel/container';
import { now } from '@/server/laravel/clock';
import { SyncRailwayServices } from '@/server/jobs/SyncRailwayServices';
import { ExternalService } from '@/server/models/ExternalService';
import { Integration } from '@/server/models/Integration';
import { RailwayService } from '@/server/models/RailwayService';
import type { Workspace } from '@/server/models/Workspace';
import { Queue } from '@/server/queue';
import { ExternalServices } from '@/server/support/ExternalServices/ExternalServices';
import { Capability } from '@/server/support/Integrations/Capability';
import { RailwayCost } from '@/server/support/Integrations/Railway/RailwayCost';
import { RailwayMetrics, type RailwayRange } from '@/server/support/Integrations/Railway/RailwayMetrics';
import { RailwayPrices } from '@/server/support/Integrations/Railway/RailwayPrices';
import { RailwaySync } from '@/server/support/Integrations/Railway/RailwaySync';
import { WorkspaceFactory } from '@tests/factories';
import { travel, travelTo } from '@tests/harness';
import { FakeRailway } from '@tests/Support/FakeRailway';

type Row = Record<string, unknown>;

const REFUSED = 'Railway turned the token down. Use an account or workspace token, copied in full. Project tokens don’t work here.';
const UNREACHABLE = 'Railway says this token can’t reach that. Use an account token, or a workspace token that can see it.';
const GONE = 'Railway doesn’t have this service any more.';
const LIMITED = 'Railway is limiting requests from this account right now. Try again in a few minutes.';
const AT = '2026-12-05T21:10:00+00:00';
const PERIOD = { start: '2026-11-20T00:00:00.000Z', end: '2026-12-20T00:00:00.000Z' };

let slept: number[] = [];

beforeEach(() => {
    slept = [];
    app.instance('sleep', { usleep: (microseconds: number) => void slept.push(microseconds) });
    travelTo('2026-12-05T21:10:00Z');
});

async function rwAccount(workspace: Workspace, token: string = FakeRailway.TOKEN, attributes: Row = {}): Promise<Integration> {
    const account = token === FakeRailway.ACCOUNT_TOKEN ? { label: 'Railway', meta: { workspaces: 2, workspace: null, names: 'Acme, Side projects' } } : { label: 'Acme', meta: { workspaces: 1, workspace: 'Acme', names: 'Acme' } };

    return workspace.integrations().create({
        provider: 'railway',
        ...account,
        credentials: { token },
        fingerprint: Integration.fingerprintOf('railway', { token }),
        status: Integration.CONNECTED,
        last_checked_at: now(),
        ...attributes,
    });
}

let named = 0;

/** A service imported from Railway as the import leaves it: an external service and its railway_services row, named as Railway names it. */
async function rwImported(railway: FakeRailway, integration: Integration, serviceId: string, environmentId: string, attributes: Row = {}): Promise<RailwayService> {
    const environment = railway.environments.get(environmentId);
    const projectId = environment?.projectId ?? String(attributes.project_id ?? 'prj-gone');
    const project = railway.projects.get(projectId);
    const serviceName = railway.services.get(serviceId)?.name ?? serviceId;
    const external = await ExternalService.forceCreate({
        workspace_id: integration.workspace_id,
        integration_id: integration.id,
        name: `${serviceName} ${++named}`,
        kind: 'app',
        provider: 'Railway',
        logo: 'railway',
    });

    return RailwayService.forceCreate({
        workspace_id: integration.workspace_id,
        integration_id: integration.id,
        external_service_id: external.id,
        railway_workspace_id: project?.workspaceId ?? 'ws-acme',
        project_id: projectId,
        project_name: project?.name ?? 'Gone',
        environment_id: environmentId,
        environment_name: environment?.name ?? 'old',
        service_id: serviceId,
        service_name: serviceName,
        ...attributes,
    });
}

const fresh = async (row: RailwayService): Promise<RailwayService> => (await RailwayService.query().find(row.id))!;

const settings = async (integration: Integration) => RailwaySync.settingsOf((await Integration.query().find(integration.id))!);

const sync = async (integration: Integration): Promise<void> => RailwaySync.make().sync((await Integration.query().find(integration.id))!);

describe('integrations:railway', () => {
    test('queues one sync for each Railway account with imported services that isn’t failing', async () => {
        const railway = FakeRailway.install();
        Queue.fake();
        const first = await rwAccount(await WorkspaceFactory.new().create());
        await rwImported(railway, first, 'svc-web', 'env-shop-prod');
        const empty = await rwAccount(await WorkspaceFactory.new().create());
        const failing = await rwAccount(await WorkspaceFactory.new().create(), FakeRailway.TOKEN, { status: Integration.FAILING });
        await rwImported(railway, failing, 'svc-web', 'env-shop-prod');
        const second = await rwAccount(await WorkspaceFactory.new().create(), FakeRailway.ACCOUNT_TOKEN);
        await rwImported(railway, second, 'svc-bot', 'env-lab-prod');

        await artisan('integrations:railway').expectsOutput('Queued 2 Railway syncs.').assertSuccessful();

        Queue.assertPushed(SyncRailwayServices, 2);
        expect(Queue.pushed(SyncRailwayServices).map((job: SyncRailwayServices) => job.integrationId)).toEqual([first.id, second.id]);
        Queue.assertNotPushed(SyncRailwayServices, (job: SyncRailwayServices) => job.integrationId === empty.id || job.integrationId === failing.id);
        expect(railway.calls).toEqual([]);
    });

    test('the job is one per account at a time, tried once, and syncs it', async () => {
        const railway = FakeRailway.install();
        const integration = await rwAccount(await WorkspaceFactory.new().create());
        const web = await rwImported(railway, integration, 'svc-web', 'env-shop-prod');

        const job = new SyncRailwayServices(integration.id);
        expect([SyncRailwayServices.shouldBeUnique, job.uniqueId(), job.uniqueFor, job.tries, job.timeout]).toEqual([true, String(integration.id), 600, 1, 300]);
        await job.handle();

        expect((await fresh(web)).details?.status).toBe('up');
    });

    test('the account says what it keeps up to date', () => {
        expect(Capability.ServiceUsage.toArray()).toEqual({
            key: 'service_usage',
            label: 'Usage and cost',
            description: 'Keeps each imported service’s status, CPU, memory, storage and network up to date, and what it has cost this billing period.',
        });
    });
});

describe('a sync', () => {
    test('keeps each service’s state, deployment, metrics, volumes and cost, and the external service shows the state', async () => {
        const railway = FakeRailway.install();
        const integration = await rwAccount(await WorkspaceFactory.new().create(), FakeRailway.TOKEN, { settings: { kept: true } });
        const web = await rwImported(railway, integration, 'svc-web', 'env-shop-prod');
        const api = await rwImported(railway, integration, 'svc-api', 'env-shop-prod');
        const db = await rwImported(railway, integration, 'svc-db', 'env-shop-prod');
        const ghost = await rwImported(railway, integration, 'svc-ghost', 'env-blog-prod');

        await sync(integration);

        const synced = await fresh(web);
        expect(synced.details).toStrictEqual({
            status: 'up',
            deployment: { id: 'dep-1', status: 'SUCCESS', createdAt: '2026-12-01T10:01:00.000Z', stopped: false, canRedeploy: true, canRollback: true },
            running: { id: 'dep-1', status: 'SUCCESS', createdAt: '2026-12-01T10:01:00.000Z', stopped: false },
            source: { image: null, repo: 'acme/shop' },
            domains: ['shop.example.com', 'web-production.up.railway.app'],
            region: 'europe-west4',
            replicas: 2,
            dashboard: 'https://railway.com/project/prj-shop/service/svc-web?environmentId=env-shop-prod',
            volumes: [],
        });
        expect(synced.metrics).toStrictEqual({ cpu: 0.25, cpuLimit: 8, memoryGb: 0.5, memoryLimitGb: 8, diskGb: null, networkRxGb: 0.002, networkTxGb: 0.004, at: AT });
        expect(synced.cost).toStrictEqual({ amount: 7.5, at: AT, period: null });
        expect(synced.sync_error).toBeNull();
        expect(synced.synced_at?.toIso8601String()).toBe(AT);

        expect((await fresh(db)).details?.volumes).toEqual([{ mountPath: '/var/lib/postgresql/data', sizeMb: 5000, usedMb: 812.5 }]);
        expect((await fresh(db)).metrics).toMatchObject({ diskGb: 0.8 });
        expect((await fresh(db)).cost?.amount).toBe(12.8);
        // Blog has a restricted environment, so it's read an environment at a time.
        expect((await fresh(ghost)).details).toMatchObject({ status: 'paused', deployment: { status: 'SLEEPING' } });
        expect((await fresh(ghost)).metrics).toStrictEqual({ cpu: null, cpuLimit: null, memoryGb: null, memoryLimitGb: null, diskGb: null, networkRxGb: null, networkTxGb: null, at: null });

        for (const [row, status] of [
            [web, 'up'],
            [api, 'down'],
            [ghost, 'paused'],
        ] as const) {
            expect(await ExternalServices.status((await ExternalService.query().find(row.external_service_id))!)).toBe(status);
        }

        const after = (await Integration.query().find(integration.id))!;
        expect(after.settings?.kept).toBe(true);
        expect(RailwaySync.settingsOf(after)).toStrictEqual({
            costs: {
                'ws-acme': { name: 'Acme', current: null, usage: 24.45, estimate: 47.5, projects: { 'prj-shop': 41, 'prj-blog': 6.5 }, period: null, at: AT, error: null },
            },
            costsAt: AT,
            syncedAt: AT,
            error: null,
        });
        expect(after.status).toBe(Integration.CONNECTED);
        expect(JSON.stringify([after.settings, (await RailwayService.query().get()).map((row) => row.toArray())])).not.toContain(FakeRailway.TOKEN);
    });

    test('costs are Railway’s usage at its prices, and the bill and its period come when the token can read them', async () => {
        const railway = FakeRailway.install();
        const integration = await rwAccount(await WorkspaceFactory.new().create(), FakeRailway.ACCOUNT_TOKEN);
        const web = await rwImported(railway, integration, 'svc-web', 'env-shop-prod');
        const preview = await rwImported(railway, integration, 'svc-web', 'env-shop-pr');
        const bot = await rwImported(railway, integration, 'svc-bot', 'env-lab-prod');

        await sync(integration);

        // web: 4,320 vCPU-minutes × $20 / 43,200 + 21,600 GB-minutes × $10 / 43,200 + 10 GB × $0.05
        expect((await fresh(web)).cost).toStrictEqual({ amount: 2 + 5 + 0.5, at: AT, period: PERIOD });
        // the same service in the PR environment: 216 vCPU-minutes and 2,160 GB-minutes
        expect((await fresh(preview)).cost?.amount).toBe(0.1 + 0.5);
        // bot: 864 vCPU-minutes and 4,320 GB-minutes
        expect((await fresh(bot)).cost).toStrictEqual({ amount: 1.4, at: AT, period: PERIOD });

        expect((await settings(integration)).costs).toStrictEqual({
            'ws-acme': { name: 'Acme', current: 26.12, usage: 24.45, estimate: 47.5, projects: { 'prj-shop': 41 }, period: PERIOD, at: AT, error: null },
            'ws-side': { name: 'Side projects', current: 1.4, usage: 1.4, estimate: 7, projects: { 'prj-lab': 7 }, period: PERIOD, at: AT, error: null },
        });
        expect(railway.operations().filter((operation) => operation === 'RailwayTokenContext')).toHaveLength(1);
    });

    test('dollars per unit are Railway’s monthly prices over a 30-day month', () => {
        expect(RailwayPrices.dollars('CPU_USAGE', 43_200)).toBeCloseTo(20);
        expect(RailwayPrices.dollars('MEMORY_USAGE_GB', 43_200)).toBeCloseTo(10);
        expect(RailwayPrices.dollars('DISK_USAGE_GB', 43_200)).toBeCloseTo(0.15);
        expect(RailwayPrices.dollars('BACKUP_USAGE_GB', 43_200)).toBeCloseTo(0.15);
        expect(RailwayPrices.dollars('NETWORK_TX_GB', 3)).toBeCloseTo(0.15);
        expect(RailwayPrices.dollars('NETWORK_RX_GB', 3)).toBe(0);
        expect(RailwayCost.total([{ measurement: 'CPU_USAGE', value: 4320 }, { measurement: 'MEMORY_USAGE_GB', value: 21600 }])).toBe(7);
    });

    test('usage without an environment goes only to a service it can’t be confused with', async () => {
        const railway = FakeRailway.install();
        railway.usageWithoutEnvironments = true;
        const integration = await rwAccount(await WorkspaceFactory.new().create());
        const web = await rwImported(railway, integration, 'svc-web', 'env-shop-prod');
        const preview = await rwImported(railway, integration, 'svc-web', 'env-shop-pr');
        const api = await rwImported(railway, integration, 'svc-api', 'env-shop-prod');

        await sync(integration);

        expect((await fresh(web)).cost).toStrictEqual({ amount: null, at: AT, period: null });
        expect((await fresh(preview)).cost?.amount).toBeNull();
        expect((await fresh(api)).cost?.amount).toBe(1.2);
    });

    test('a service that doesn’t say its Railway workspace is costed in the token’s only one', async () => {
        const railway = FakeRailway.install();
        const integration = await rwAccount(await WorkspaceFactory.new().create());
        const web = await rwImported(railway, integration, 'svc-web', 'env-shop-prod', { railway_workspace_id: null });

        await sync(integration);

        expect((await fresh(web)).cost?.amount).toBe(7.5);
        expect(Object.keys((await settings(integration)).costs)).toEqual(['ws-acme']);
        expect(railway.calls.find((call) => call.operation === 'RailwayUsage')?.variables).toEqual({ workspaceId: 'ws-acme' });
        expect(railway.operations()).toContain('RailwayTokenContext');
    });

    test('a service, environment or project Railway doesn’t have any more stays, as unknown, with an error', async () => {
        const railway = FakeRailway.install();
        const integration = await rwAccount(await WorkspaceFactory.new().create());
        const web = await rwImported(railway, integration, 'svc-web', 'env-shop-prod');
        const api = await rwImported(railway, integration, 'svc-api', 'env-shop-prod', { details: { status: 'down', region: 'us-west2' } });
        const oldEnvironment = await rwImported(railway, integration, 'svc-web', 'env-shop-old', { project_id: 'prj-shop' });
        const gone = await rwImported(railway, integration, 'svc-x', 'env-x', { project_id: 'prj-gone' });
        railway.instances.delete('env-shop-prod:svc-api');

        await sync(integration);

        expect((await fresh(api)).details).toStrictEqual({ status: 'unknown', region: 'us-west2' });
        for (const row of [api, oldEnvironment, gone]) {
            expect((await fresh(row)).sync_error).toBe(GONE);
            expect((await fresh(row)).details?.status).toBe('unknown');
            expect((await fresh(row)).metrics).toBeNull();
        }
        expect(await ExternalServices.status((await ExternalService.query().find(api.external_service_id))!)).toBe('unknown');
        expect((await fresh(web)).sync_error).toBeNull();
        expect(await RailwayService.query().count()).toBe(4);
        expect(railway.calls.filter((call) => call.operation === 'RailwayServiceMetrics').map((call) => call.variables.environmentId)).toEqual(['env-shop-prod']);
    });

    test('names changed in Railway are kept', async () => {
        const railway = FakeRailway.install();
        const integration = await rwAccount(await WorkspaceFactory.new().create());
        const web = await rwImported(railway, integration, 'svc-web', 'env-shop-prod');
        railway.projects.get('prj-shop')!.name = 'Shop';
        railway.environments.get('env-shop-prod')!.name = 'prod';
        railway.services.get('svc-web')!.name = 'storefront';

        await sync(integration);

        expect((await fresh(web)).toArray()).toMatchObject({ project_name: 'Shop', environment_name: 'prod', service_name: 'storefront' });
    });

    test('a project that fails gives its services the error, and the others are synced', async () => {
        const railway = FakeRailway.install();
        railway.failNext('RailwayEnvironmentDetail', 503).failNext('RailwayEnvironmentDetail', 503).failNext('RailwayEnvironmentDetail', 503);
        const integration = await rwAccount(await WorkspaceFactory.new().create());
        const web = await rwImported(railway, integration, 'svc-web', 'env-shop-prod');
        const ghost = await rwImported(railway, integration, 'svc-ghost', 'env-blog-prod', { details: { status: 'up' } });

        await sync(integration);

        expect((await fresh(ghost)).sync_error).toBe('Railway isn’t answering properly right now. Try again in a few minutes.');
        expect((await fresh(ghost)).details).toStrictEqual({ status: 'up' });
        expect((await fresh(web)).details?.status).toBe('up');
        expect(railway.calls.filter((call) => call.operation === 'RailwayServiceMetrics').map((call) => call.variables.environmentId)).toEqual(['env-shop-prod']);
        expect((await settings(integration)).error).toBeNull();
    });

    test('metrics that fail give the environment’s services the error and keep what they had', async () => {
        const railway = FakeRailway.install();
        railway.failNext('RailwayServiceMetrics', 200, { errors: [{ message: 'Something odd happened' }], data: null });
        const integration = await rwAccount(await WorkspaceFactory.new().create());
        const web = await rwImported(railway, integration, 'svc-web', 'env-shop-prod', { metrics: { cpu: 1 } });

        await sync(integration);

        expect((await fresh(web)).toArray()).toMatchObject({ sync_error: 'Railway said: Something odd happened.', metrics: { cpu: 1 }, details: { status: 'up' } });
    });

    test('a project the token can’t reach any more gives its services an error, and the account stays connected', async () => {
        const railway = FakeRailway.install();
        const integration = await rwAccount(await WorkspaceFactory.new().create());
        const bot = await rwImported(railway, integration, 'svc-bot', 'env-lab-prod');

        await sync(integration);

        expect((await fresh(bot)).sync_error).toBe(UNREACHABLE);
        expect((await Integration.query().find(integration.id))!.status).toBe(Integration.CONNECTED);
        expect((await settings(integration)).costs['ws-side']).toMatchObject({ error: UNREACHABLE, current: null, at: AT });
        expect(railway.operations()).not.toContain('RailwayServiceMetrics');
        expect(railway.operations()).toContain('RailwayTokenContext');
    });

    test('a token Railway turns down marks the account failing, as Check again does, and nothing more is read', async () => {
        const railway = FakeRailway.install();
        const integration = await rwAccount(await WorkspaceFactory.new().create());
        const web = await rwImported(railway, integration, 'svc-web', 'env-shop-prod', { details: { status: 'up' }, metrics: { cpu: 1 } });
        railway.revoke(FakeRailway.TOKEN);

        await sync(integration);

        const after = (await Integration.query().find(integration.id))!;
        expect([after.status, after.last_error]).toEqual([Integration.FAILING, REFUSED]);
        expect(RailwaySync.settingsOf(after).error).toBe(REFUSED);
        expect((await fresh(web)).toArray()).toMatchObject({ details: { status: 'up' }, metrics: { cpu: 1 }, sync_error: null });
        expect(railway.operations()).toEqual(['RailwayProjectDetail', 'RailwayEnvironmentDetail', 'RailwayTokenContext']);

        Queue.fake();
        await artisan('integrations:railway').expectsOutput('Queued 0 Railway syncs.');
        await sync(integration);
        expect(railway.calls).toHaveLength(3);
    });

    test('a rate limit stops the sync and keeps what the services had', async () => {
        const railway = FakeRailway.install();
        railway.failNext('RailwayProjectDetail', 429, null, { 'Retry-After': '3600' });
        const integration = await rwAccount(await WorkspaceFactory.new().create());
        const kept = { details: { status: 'down' }, metrics: { cpu: 1 }, cost: { amount: 3, at: '2026-12-05T20:00:00+00:00', period: null } };
        const web = await rwImported(railway, integration, 'svc-web', 'env-shop-prod', kept);

        await sync(integration);

        expect((await fresh(web)).toArray()).toMatchObject({ ...kept, sync_error: null, synced_at: null });
        expect(railway.operations()).toEqual(['RailwayProjectDetail']);
        expect(await settings(integration)).toStrictEqual({ costs: {}, costsAt: null, syncedAt: null, error: LIMITED });

        // Limited in the middle: what was read before it is kept, the rest waits for the next sync.
        travel(5).minutes();
        railway.failNext('RailwayServiceMetrics', 429, null, { 'Retry-After': '3600' });
        await sync(integration);

        expect((await fresh(web)).toArray()).toMatchObject({ details: { status: 'up' }, metrics: { cpu: 1 }, cost: kept.cost, sync_error: null });
        expect(railway.operations()).not.toContain('RailwayUsage');
        expect((await settings(integration)).error).toBe(LIMITED);

        travel(5).minutes();
        await sync(integration);
        expect(await settings(integration)).toMatchObject({ error: null, syncedAt: '2026-12-05T21:20:00+00:00', costsAt: '2026-12-05T21:20:00+00:00' });
    });

    test('costs one request per project and per environment, three per Railway workspace for costs, and costs again only after 55 minutes', async () => {
        const railway = FakeRailway.install();
        const integration = await rwAccount(await WorkspaceFactory.new().create(), FakeRailway.ACCOUNT_TOKEN);
        await rwImported(railway, integration, 'svc-web', 'env-shop-prod');
        await rwImported(railway, integration, 'svc-api', 'env-shop-prod');
        await rwImported(railway, integration, 'svc-web', 'env-shop-pr');
        await rwImported(railway, integration, 'svc-bot', 'env-lab-prod');
        // Blog has an environment the token can't open: refused whole once, then read an environment at a time.
        await rwImported(railway, integration, 'svc-ghost', 'env-blog-prod');
        const counted = async (): Promise<string[]> => {
            const from = railway.calls.length;
            await sync(integration);

            return railway
                .operations()
                .slice(from)
                .sort();
        };
        const statusAndMetrics = [
            'RailwayEnvironmentDetail',
            'RailwayProjectDetail',
            'RailwayProjectDetail',
            'RailwayServiceMetrics',
            'RailwayServiceMetrics',
            'RailwayServiceMetrics',
            'RailwayServiceMetrics',
        ];
        const costs = ['RailwayBilling', 'RailwayBilling', 'RailwayEstimatedUsage', 'RailwayEstimatedUsage', 'RailwayUsage', 'RailwayUsage'];

        // The first time, the token's workspaces are read for their names, and Blog is tried whole.
        expect(await counted()).toEqual([...statusAndMetrics, ...costs, 'RailwayTokenContext', 'RailwayProjectDetail'].sort());
        expect(railway.maxInFlight).toBeLessThanOrEqual(RailwaySync.IN_FLIGHT);

        travel(5).minutes();
        expect(await counted()).toEqual(statusAndMetrics);
        travel(49).minutes();
        expect(await counted()).toEqual(statusAndMetrics);
        travel(1).minutes();
        expect(await counted()).toEqual([...statusAndMetrics, ...costs].sort());
        expect((await settings(integration)).costsAt).toBe('2026-12-05T22:05:00+00:00');
    });

    test('a service imported since costs were read gets its cost on the next sync', async () => {
        const railway = FakeRailway.install();
        const integration = await rwAccount(await WorkspaceFactory.new().create());
        await rwImported(railway, integration, 'svc-web', 'env-shop-prod');
        await sync(integration);

        travel(5).minutes();
        const api = await rwImported(railway, integration, 'svc-api', 'env-shop-prod');
        await sync(integration);

        expect((await fresh(api)).cost).toStrictEqual({ amount: 1.2, at: '2026-12-05T21:15:00+00:00', period: null });
        expect(railway.operations().filter((operation) => operation === 'RailwayUsage')).toHaveLength(2);
    });

    test('never more than four requests at once', async () => {
        const railway = FakeRailway.install().manyProjects(8);
        const integration = await rwAccount(await WorkspaceFactory.new().create());
        for (let i = 1; i <= 8; i++) {
            const id = `prj-bulk-${String(i).padStart(3, '0')}`;
            await rwImported(railway, integration, id + '-app', id + '-prod');
        }

        await sync(integration);

        expect(railway.maxInFlight).toBe(4);
        expect(railway.operations().filter((operation) => operation === 'RailwayProjectDetail')).toHaveLength(8);
        expect(railway.operations().filter((operation) => operation === 'RailwayServiceMetrics')).toHaveLength(8);
    });

    test('an account disconnected while it syncs is left alone', async () => {
        const railway = FakeRailway.install();
        const integration = await rwAccount(await WorkspaceFactory.new().create());
        await rwImported(railway, integration, 'svc-web', 'env-shop-prod');
        const answer = railway.handle.bind(railway);
        railway.handle = async (request) => {
            if (String(request.data()?.query).includes('RailwayServiceMetrics')) await Integration.query().whereKey(integration.id).delete();
            return answer(request);
        };

        await sync(integration);

        expect(await Integration.query().count()).toBe(0);
    });

    test('nothing is read for a failing account, one without imported services, or a workspace that isn’t active', async () => {
        const railway = FakeRailway.install();
        const failing = await rwAccount(await WorkspaceFactory.new().create(), FakeRailway.TOKEN, { status: Integration.FAILING });
        await rwImported(railway, failing, 'svc-web', 'env-shop-prod');
        const empty = await rwAccount(await WorkspaceFactory.new().create());
        const lapsed = await rwAccount(await WorkspaceFactory.new().trialExpired().create());
        await rwImported(railway, lapsed, 'svc-web', 'env-shop-prod');

        for (const integration of [failing, empty, lapsed]) await sync(integration);

        expect(railway.calls).toEqual([]);
        expect((await Integration.query().find(lapsed.id))!.settings).toBeNull();
    });
});

describe('history', () => {
    test('reads one service in one environment at Railway’s sample rate for the range, and keeps it a minute', async () => {
        const railway = FakeRailway.install();
        const integration = await rwAccount(await WorkspaceFactory.new().create());
        const web = await rwImported(railway, integration, 'svc-web', 'env-shop-prod');
        const ranges: [RailwayRange, string, number][] = [
            ['1h', '2026-12-05T20:10:00Z', 30],
            ['6h', '2026-12-05T15:10:00Z', 60],
            ['24h', '2026-12-04T21:10:00Z', 240],
            ['7d', '2026-11-28T21:10:00Z', 3600],
            ['30d', '2026-11-05T21:10:00Z', 14400],
        ];

        for (const [range, startDate, sampleRateSeconds] of ranges) {
            const history = await RailwayMetrics.make().history(integration, web, range);
            expect(history.range).toBe(range);
            expect(railway.calls.at(-1)).toMatchObject({
                operation: 'RailwayServiceMetrics',
                variables: { projectId: 'prj-shop', environmentId: 'env-shop-prod', serviceId: 'svc-web', startDate, endDate: '2026-12-05T21:10:00Z', sampleRateSeconds },
            });
            expect(railway.calls.at(-1)!.variables.volumes).toBeUndefined();
            expect(history.points[1].ts - history.points[0].ts).toBe(sampleRateSeconds);
            expect(history.points.at(-1)).toEqual({ ts: Math.floor(Date.parse('2026-12-05T21:10:00Z') / 1000 / sampleRateSeconds) * sampleRateSeconds, cpu: 0.25, cpuLimit: 8, memoryGb: 0.5, memoryLimitGb: 8, diskGb: null, networkRxGb: 0.002, networkTxGb: 0.004 });
        }
        expect(railway.calls).toHaveLength(5);

        await RailwayMetrics.make().history(integration, web, '1h');
        expect(railway.calls).toHaveLength(5);
        travel(61).seconds();
        await RailwayMetrics.make().history(integration, web, '1h');
        expect(railway.calls).toHaveLength(6);
    });

    test('merges the measurements into one point per time, oldest first', async () => {
        const railway = FakeRailway.install();
        const integration = await rwAccount(await WorkspaceFactory.new().create());
        const web = await rwImported(railway, integration, 'svc-web', 'env-shop-prod');
        const at = Date.parse('2026-12-05T21:00:00Z') / 1000;
        railway.noMetrics('svc-web', 'env-shop-prod').samples('svc-web', 'env-shop-prod', 'CPU_USAGE', [
            [at + 30, 0.5],
            [at, 0.25],
        ]);
        railway.samples('svc-web', 'env-shop-prod', 'MEMORY_USAGE_GB', [[at + 30, 1.5]]);

        const { points } = await RailwayMetrics.make().history(integration, web, '1h');

        const none = { cpuLimit: null, memoryLimitGb: null, diskGb: null, networkRxGb: null, networkTxGb: null };
        expect(points).toEqual([
            { ts: at, cpu: 0.25, memoryGb: null, ...none },
            { ts: at + 30, cpu: 0.5, memoryGb: 1.5, ...none },
        ]);
    });

    test('the newest reading takes each measurement’s newest value, and leaves other services’ out', () => {
        const results = [
            { measurement: 'CPU_USAGE', tags: { serviceId: 'svc-1' }, values: [{ ts: 200, value: 0.2 }, { ts: 100, value: 0.1 }] },
            { measurement: 'MEMORY_USAGE_GB', tags: { serviceId: 'svc-1' }, values: [{ ts: 140, value: 1 }] },
            { measurement: 'CPU_USAGE', tags: { serviceId: 'svc-2' }, values: [{ ts: 300, value: 9 }] },
            { measurement: 'EPHEMERAL_DISK_USAGE_GB', tags: { serviceId: 'svc-1' }, values: [{ ts: 400, value: 9 }] },
        ];

        expect(RailwayMetrics.latest(results, 'svc-1')).toEqual({
            cpu: 0.2,
            cpuLimit: null,
            memoryGb: 1,
            memoryLimitGb: null,
            diskGb: null,
            networkRxGb: null,
            networkTxGb: null,
            at: '1970-01-01T00:03:20+00:00',
        });
        expect(RailwayMetrics.isRange('7d')).toBe(true);
        expect(RailwayMetrics.isRange('2d')).toBe(false);
    });
});
