/** The sync that keeps imported Railway services' state, metrics and cost up to date, and a service's metric history. */
import { beforeEach, describe, expect, test } from 'vitest';
import { artisan } from '@/server/console/kernel';
import { SyncRailwayServices } from '@/server/jobs/SyncRailwayServices';
import { app } from '@/server/laravel/container';
import { ExternalService } from '@/server/models/ExternalService';
import { Integration } from '@/server/models/Integration';
import { RailwayService } from '@/server/models/RailwayService';
import { Queue } from '@/server/queue';
import { ExternalServices } from '@/server/support/ExternalServices/ExternalServices';
import { RailwayCost } from '@/server/support/Integrations/Railway/RailwayCost';
import { RailwayMetrics, type RailwayRange } from '@/server/support/Integrations/Railway/RailwayMetrics';
import { RailwayPrices } from '@/server/support/Integrations/Railway/RailwayPrices';
import { RailwaySync } from '@/server/support/Integrations/Railway/RailwaySync';
import { WorkspaceFactory } from '@tests/factories';
import { travel, travelTo } from '@tests/harness';
import { FakeRailway } from '@tests/Support/FakeRailway';
import { fresh, REFUSED, rwAccount, rwImported, type Row, UNAVAILABLE, UNREACHABLE } from './railway.helpers';

const GONE = 'Railway doesn’t have this service any more.';
const LIMITED = 'Railway is limiting requests from this account right now. Try again in a few minutes.';
const AT = '2026-12-05T21:10:00+00:00';

beforeEach(() => {
    app.instance('sleep', { usleep: () => undefined });
    travelTo('2026-12-05T21:10:00Z');
});

const account = async (token: string = FakeRailway.TOKEN, attributes: Row = {}): Promise<Integration> => rwAccount(await WorkspaceFactory.new().create(), token, attributes);

const imported = async (railway: FakeRailway, integration: Integration, serviceId: string, environmentId: string, row: Row = {}): Promise<RailwayService> =>
    (await rwImported(railway, integration, serviceId, environmentId, row, `${serviceId} ${environmentId}`)).row;

const reload = async (integration: Integration): Promise<Integration> => (await Integration.query().find(integration.id))!;

const sync = async (integration: Integration): Promise<void> => RailwaySync.make().sync(await reload(integration));

const settings = async (integration: Integration) => RailwaySync.settingsOf(await reload(integration));

describe('integrations:railway', () => {
    test('queues one sync, unique and tried once, for each Railway account with imported services that isn’t failing', async () => {
        const railway = FakeRailway.install();
        Queue.fake();
        const first = await account();
        const api = await imported(railway, first, 'svc-api', 'env-shop-prod');
        await account();
        await imported(railway, await account(FakeRailway.TOKEN, { status: Integration.FAILING }), 'svc-web', 'env-shop-prod');
        const second = await account(FakeRailway.ACCOUNT_TOKEN);
        await imported(railway, second, 'svc-bot', 'env-lab-prod');

        await artisan('integrations:railway').expectsOutput('Queued 2 Railway syncs.').assertSuccessful();

        const jobs = Queue.pushed(SyncRailwayServices) as SyncRailwayServices[];
        expect(jobs.map((job) => job.integrationId)).toEqual([first.id, second.id]);
        expect(railway.calls).toEqual([]);
        // One per account at a time, tried once.
        expect([SyncRailwayServices.shouldBeUnique, jobs[0].uniqueId(), jobs[0].uniqueFor, jobs[0].tries, jobs[0].timeout]).toEqual([true, String(first.id), 600, 1, 300]);
        await jobs[0].handle();
        expect((await fresh(api)).details?.status).toBe('down');
    });
});

describe('a sync', () => {
    test('keeps each service’s state, deployment, names, metrics, volumes and cost, and the external service shows the state', async () => {
        const railway = FakeRailway.install();
        const integration = await account(FakeRailway.TOKEN, { settings: { kept: true } });
        const web = await imported(railway, integration, 'svc-web', 'env-shop-prod');
        const api = await imported(railway, integration, 'svc-api', 'env-shop-prod');
        const db = await imported(railway, integration, 'svc-db', 'env-shop-prod');
        const ghost = await imported(railway, integration, 'svc-ghost', 'env-blog-prod');
        railway.projects.get('prj-shop')!.name = 'Shop';
        railway.environments.get('env-shop-prod')!.name = 'prod';
        railway.services.get('svc-web')!.name = 'storefront';

        await sync(integration);

        const synced = await fresh(web);
        expect(synced.toArray()).toMatchObject({ project_name: 'Shop', environment_name: 'prod', service_name: 'storefront', sync_error: null });
        expect(synced.details).toStrictEqual({
            status: 'up', region: 'europe-west4', replicas: 2, source: { image: null, repo: 'acme/shop' }, domains: ['shop.example.com', 'web-production.up.railway.app'], volumes: [],
            deployment: { id: 'dep-1', status: 'SUCCESS', createdAt: '2026-12-01T10:01:00.000Z', stopped: false, canRedeploy: true, canRollback: true },
            running: { id: 'dep-1', status: 'SUCCESS', createdAt: '2026-12-01T10:01:00.000Z', stopped: false },
            dashboard: 'https://railway.com/project/prj-shop/service/svc-web?environmentId=env-shop-prod',
        });
        expect(synced.metrics).toStrictEqual({ cpu: 0.25, cpuLimit: 8, memoryGb: 0.5, memoryLimitGb: 8, diskGb: null, networkRxGb: 0.002, networkTxGb: 0.004, at: AT });
        expect(synced.cost).toStrictEqual({ amount: 7.5, at: AT, period: null });
        expect(synced.synced_at?.toIso8601String()).toBe(AT);

        expect((await fresh(db)).toArray()).toMatchObject({ details: { volumes: [{ mountPath: '/var/lib/postgresql/data', sizeMb: 5000, usedMb: 812.5 }] }, metrics: { diskGb: 0.8 }, cost: { amount: 1.8 } });
        // Blog has a restricted environment, so it's read an environment at a time.
        expect((await fresh(ghost)).details).toMatchObject({ status: 'paused', deployment: { status: 'SLEEPING' } });
        expect((await fresh(ghost)).metrics).toMatchObject({ cpu: null, at: null });
        const shown = async (row: RailwayService) => ExternalServices.status((await ExternalService.query().find(row.external_service_id))!);
        expect([await shown(web), await shown(api), await shown(ghost)]).toEqual(['up', 'down', 'paused']);

        const after = await reload(integration);
        expect([after.status, after.settings?.kept]).toEqual([Integration.CONNECTED, true]);
        expect(RailwaySync.settingsOf(after)).toStrictEqual({
            costs: { 'ws-acme': { name: 'Acme', current: null, usage: 10.1, estimate: 35, projects: { 'prj-shop': 30, 'prj-blog': 5 }, period: null, at: AT, error: null } },
            costsAt: AT,
            syncedAt: AT,
            error: null,
        });
    });

    test('costs are Railway’s usage at its prices, with the bill and its period when the token can read them', async () => {
        const railway = FakeRailway.install();
        const integration = await account(FakeRailway.ACCOUNT_TOKEN);
        const web = await imported(railway, integration, 'svc-web', 'env-shop-prod');
        const preview = await imported(railway, integration, 'svc-web', 'env-shop-pr');
        const bot = await imported(railway, integration, 'svc-bot', 'env-lab-prod');

        await sync(integration);

        // web: 4,320 vCPU-minutes x $20 / 43,200 + 21,600 GB-minutes x $10 / 43,200 + 10 GB x $0.05
        expect((await fresh(web)).cost).toStrictEqual({ amount: 2 + 5 + 0.5, at: AT, period: FakeRailway.PERIOD });
        expect((await fresh(preview)).cost?.amount).toBe(0.6);
        expect((await fresh(bot)).cost).toStrictEqual({ amount: 1.4, at: AT, period: FakeRailway.PERIOD });
        expect((await settings(integration)).costs).toStrictEqual({
            'ws-acme': { name: 'Acme', current: 12.34, usage: 10.1, estimate: 35, projects: { 'prj-shop': 30 }, period: FakeRailway.PERIOD, at: AT, error: null },
            'ws-side': { name: 'Side projects', current: 1.4, usage: 1.4, estimate: 5, projects: { 'prj-lab': 5 }, period: FakeRailway.PERIOD, at: AT, error: null },
        });
    });

    test.each<[string, number, number]>([
        ['CPU_USAGE', 43_200, 20],
        ['MEMORY_USAGE_GB', 43_200, 10],
        ['DISK_USAGE_GB', 43_200, 0.15],
        ['BACKUP_USAGE_GB', 43_200, 0.15],
        ['NETWORK_TX_GB', 3, 0.15],
        ['NETWORK_RX_GB', 3, 0],
    ])('%s of %d costs $%d, Railway’s monthly price over a 30-day month', (measurement, value, dollars) => {
        expect(RailwayPrices.dollars(measurement, value)).toBeCloseTo(dollars);
    });

    test('usage without an environment goes only to a service it can’t be confused with', () => {
        const target = (key: string, environmentId: string, serviceId: string) => ({ key, projectId: 'prj-shop', environmentId, serviceId });
        const usage = [
            { projectId: 'prj-shop', environmentId: null, serviceId: 'svc-web', measurement: 'CPU_USAGE', value: 4320 },
            { projectId: 'prj-shop', environmentId: null, serviceId: 'svc-api', measurement: 'CPU_USAGE', value: 2160 },
            { projectId: 'prj-shop', environmentId: null, serviceId: null, measurement: 'CPU_USAGE', value: 999 },
        ];

        const costs = RailwayCost.perService(usage, [target('web', 'env-shop-prod', 'svc-web'), target('preview', 'env-shop-pr', 'svc-web'), target('api', 'env-shop-prod', 'svc-api'), target('db', 'env-shop-prod', 'svc-db')]);

        expect(Object.fromEntries(costs)).toEqual({ web: null, preview: null, api: 1, db: 0 });
    });

    test('a service that doesn’t say its Railway workspace is costed in the token’s only one', async () => {
        const railway = FakeRailway.install();
        const integration = await account();
        const web = await imported(railway, integration, 'svc-web', 'env-shop-prod', { railway_workspace_id: null });

        await sync(integration);

        expect((await fresh(web)).cost?.amount).toBe(7.5);
        expect(Object.keys((await settings(integration)).costs)).toEqual(['ws-acme']);
        expect(railway.calls.find((call) => call.operation === 'RailwayUsage')?.variables).toEqual({ workspaceId: 'ws-acme' });
    });

    test('a service, environment or project Railway doesn’t have any more stays, as unknown, with an error', async () => {
        const railway = FakeRailway.install();
        const integration = await account();
        const web = await imported(railway, integration, 'svc-web', 'env-shop-prod');
        const api = await imported(railway, integration, 'svc-api', 'env-shop-prod', { details: { status: 'down', region: 'us-west2' } });
        const oldEnvironment = await imported(railway, integration, 'svc-web', 'env-shop-old', { project_id: 'prj-shop' });
        const gone = await imported(railway, integration, 'svc-x', 'env-x', { project_id: 'prj-gone' });
        railway.instances.delete('env-shop-prod:svc-api');

        await sync(integration);

        expect((await fresh(api)).details).toStrictEqual({ status: 'unknown', region: 'us-west2' });
        for (const row of [api, oldEnvironment, gone]) expect((await fresh(row)).toArray()).toMatchObject({ sync_error: GONE, details: { status: 'unknown' }, metrics: null });
        expect(await ExternalServices.status((await ExternalService.query().find(api.external_service_id))!)).toBe('unknown');
        expect((await fresh(web)).sync_error).toBeNull();
        expect(await RailwayService.query().count()).toBe(4);
        expect(railway.calls.filter((call) => call.operation === 'RailwayServiceMetrics').map((call) => call.variables.environmentId)).toEqual(['env-shop-prod']);
    });

    test('a project or metrics read that fails gives those services the error and keeps what they had; the rest is synced', async () => {
        const railway = FakeRailway.install();
        railway.failNext('RailwayEnvironmentDetail', 503).failNext('RailwayEnvironmentDetail', 503).failNext('RailwayEnvironmentDetail', 503);
        railway.failNext('RailwayServiceMetrics', 200, { errors: [{ message: 'Something odd happened' }], data: null });
        const integration = await account();
        const web = await imported(railway, integration, 'svc-web', 'env-shop-prod', { details: { status: 'down' }, metrics: { cpu: 1 } });
        const ghost = await imported(railway, integration, 'svc-ghost', 'env-blog-prod', { details: { status: 'up' } });

        await sync(integration);

        expect((await fresh(ghost)).toArray()).toMatchObject({ sync_error: UNAVAILABLE, details: { status: 'up' } });
        expect((await fresh(web)).toArray()).toMatchObject({ sync_error: 'Railway said: Something odd happened.', metrics: { cpu: 1 }, details: { status: 'up' } });
        expect(railway.calls.filter((call) => call.operation === 'RailwayServiceMetrics').map((call) => call.variables.environmentId)).toEqual(['env-shop-prod']);
        expect((await settings(integration)).error).toBeNull();
    });

    test('a project the token can’t reach any more gives its services an error, and the account stays connected', async () => {
        const railway = FakeRailway.install();
        const integration = await account();
        const bot = await imported(railway, integration, 'svc-bot', 'env-lab-prod');

        await sync(integration);

        expect((await fresh(bot)).sync_error).toBe(UNREACHABLE);
        expect((await reload(integration)).status).toBe(Integration.CONNECTED);
        expect((await settings(integration)).costs['ws-side']).toMatchObject({ error: UNREACHABLE, current: null, at: AT });
        expect(railway.operations()).not.toContain('RailwayServiceMetrics');
    });

    test('a token Railway turns down marks the account failing, as Check again does, and nothing more is read', async () => {
        const railway = FakeRailway.install();
        const integration = await account();
        const web = await imported(railway, integration, 'svc-web', 'env-shop-prod', { details: { status: 'up' }, metrics: { cpu: 1 } });
        railway.tokens.delete(FakeRailway.TOKEN);

        await sync(integration);

        const after = await reload(integration);
        expect([after.status, after.last_error, RailwaySync.settingsOf(after).error]).toEqual([Integration.FAILING, REFUSED, REFUSED]);
        expect((await fresh(web)).toArray()).toMatchObject({ details: { status: 'up' }, metrics: { cpu: 1 }, sync_error: null });
        expect(railway.operations()).toEqual(['RailwayProjectDetail', 'RailwayEnvironmentDetail', 'RailwayTokenContext']);
        await sync(integration);
        expect(railway.calls).toHaveLength(3);
    });

    test('a rate limit stops the sync and keeps what the services had', async () => {
        const railway = FakeRailway.install();
        railway.failNext('RailwayProjectDetail', 429, null, { 'Retry-After': '3600' });
        const integration = await account();
        const kept = { details: { status: 'down' }, metrics: { cpu: 1 }, cost: { amount: 3, at: '2026-12-05T20:00:00+00:00', period: null } };
        const web = await imported(railway, integration, 'svc-web', 'env-shop-prod', { ...kept, synced_at: null });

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

    test('a sync asks once per project and environment, three times per Railway workspace for costs, and costs again only after 55 minutes or for a new service', async () => {
        const railway = FakeRailway.install();
        const integration = await account(FakeRailway.ACCOUNT_TOKEN);
        for (const [service, environment] of [
            ['svc-web', 'env-shop-prod'],
            ['svc-api', 'env-shop-prod'],
            ['svc-web', 'env-shop-pr'],
            ['svc-bot', 'env-lab-prod'],
            // Blog has an environment the token can't open: refused whole once, then read an environment at a time.
            ['svc-ghost', 'env-blog-prod'],
        ]) {
            await imported(railway, integration, service, environment);
        }
        const counted = async (): Promise<string[]> => {
            const from = railway.calls.length;
            await sync(integration);

            return railway.operations().slice(from).sort();
        };
        const details = ['RailwayEnvironmentDetail', 'RailwayProjectDetail', 'RailwayProjectDetail', ...Array<string>(4).fill('RailwayServiceMetrics')];
        const costs = ['RailwayBilling', 'RailwayBilling', 'RailwayEstimatedUsage', 'RailwayEstimatedUsage', 'RailwayUsage', 'RailwayUsage'];

        // The first time, the token's workspaces are read for their names, and Blog is tried whole.
        expect(await counted()).toEqual([...details, ...costs, 'RailwayTokenContext', 'RailwayProjectDetail'].sort());
        travel(5).minutes();
        expect(await counted()).toEqual(details);
        travel(49).minutes();
        expect(await counted()).toEqual(details);
        travel(1).minutes();
        expect(await counted()).toEqual([...details, ...costs].sort());
        expect((await settings(integration)).costsAt).toBe('2026-12-05T22:05:00+00:00');

        const db = await imported(railway, integration, 'svc-db', 'env-shop-prod');
        expect(await counted()).toEqual([...details, ...costs].sort());
        expect((await fresh(db)).cost).toStrictEqual({ amount: 1.8, at: '2026-12-05T22:05:00+00:00', period: FakeRailway.PERIOD });
    });

    test('never more than four requests at once', async () => {
        const railway = FakeRailway.install().moreProjects(8);
        const integration = await account();
        for (let i = 1; i <= 8; i++) await imported(railway, integration, `prj-more-${i}-app`, `prj-more-${i}-prod`);

        await sync(integration);

        expect(railway.maxInFlight).toBe(RailwaySync.IN_FLIGHT);
        expect(railway.operations().filter((operation) => operation === 'RailwayServiceMetrics')).toHaveLength(8);
    });

    test('an account disconnected while it syncs is left alone', async () => {
        const railway = FakeRailway.install();
        const integration = await account();
        await imported(railway, integration, 'svc-web', 'env-shop-prod');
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
        const failing = await account(FakeRailway.TOKEN, { status: Integration.FAILING });
        await imported(railway, failing, 'svc-web', 'env-shop-prod');
        const lapsed = await rwAccount(await WorkspaceFactory.new().trialExpired().create());
        await imported(railway, lapsed, 'svc-web', 'env-shop-prod');

        for (const integration of [failing, await account(), lapsed]) await sync(integration);

        expect(railway.calls).toEqual([]);
        expect((await reload(lapsed)).settings).toBeNull();
    });
});

describe('history', () => {
    test.each<[RailwayRange, string, number]>([
        ['1h', '2026-12-05T20:10:00Z', 30],
        ['6h', '2026-12-05T15:10:00Z', 60],
        ['24h', '2026-12-04T21:10:00Z', 240],
        ['7d', '2026-11-28T21:10:00Z', 3600],
        ['30d', '2026-11-05T21:10:00Z', 14400],
    ])('%s reads one service in one environment from %s at Railway’s sample rate of %ds, and keeps it a minute', async (range, startDate, sampleRateSeconds) => {
        const railway = FakeRailway.install();
        const integration = await account();
        const web = await imported(railway, integration, 'svc-web', 'env-shop-prod');

        const history = await RailwayMetrics.make().history(integration, web, range);

        const variables = { projectId: 'prj-shop', environmentId: 'env-shop-prod', serviceId: 'svc-web', startDate, endDate: '2026-12-05T21:10:00Z', sampleRateSeconds };
        expect(railway.calls).toEqual([{ operation: 'RailwayServiceMetrics', variables, token: FakeRailway.TOKEN }]);
        const ts = Math.floor(Date.parse('2026-12-05T21:10:00Z') / 1000 / sampleRateSeconds) * sampleRateSeconds;
        expect(history).toEqual({ range, points: [{ ts, cpu: 0.25, cpuLimit: 8, memoryGb: 0.5, memoryLimitGb: 8, diskGb: null, networkRxGb: 0.002, networkTxGb: 0.004 }] });

        await RailwayMetrics.make().history(integration, web, range);
        expect(railway.calls).toHaveLength(1);
        travel(61).seconds();
        await RailwayMetrics.make().history(integration, web, range);
        expect(railway.calls).toHaveLength(2);
    });

    test('samples become one point per time, oldest first, and the newest reading takes each measurement’s newest value, leaving other services out', () => {
        const results = [
            { measurement: 'CPU_USAGE', tags: { serviceId: 'svc-1' }, values: [{ ts: 200, value: 0.2 }, { ts: 100, value: 0.1 }] },
            { measurement: 'MEMORY_USAGE_GB', tags: { serviceId: 'svc-1' }, values: [{ ts: 200, value: 1 }] },
            { measurement: 'CPU_USAGE', tags: { serviceId: 'svc-2' }, values: [{ ts: 300, value: 9 }] },
            { measurement: 'EPHEMERAL_DISK_USAGE_GB', tags: { serviceId: 'svc-1' }, values: [{ ts: 400, value: 9 }] },
        ];
        const none = { cpuLimit: null, memoryLimitGb: null, diskGb: null, networkRxGb: null, networkTxGb: null };

        expect(RailwayMetrics.points(results, 'svc-1')).toEqual([
            { ts: 100, cpu: 0.1, memoryGb: null, ...none },
            { ts: 200, cpu: 0.2, memoryGb: 1, ...none },
        ]);
        expect(RailwayMetrics.latest(results, 'svc-1')).toEqual({ cpu: 0.2, memoryGb: 1, ...none, at: '1970-01-01T00:03:20+00:00' });
        expect([RailwayMetrics.isRange('7d'), RailwayMetrics.isRange('2d')]).toEqual([true, false]);
    });
});
