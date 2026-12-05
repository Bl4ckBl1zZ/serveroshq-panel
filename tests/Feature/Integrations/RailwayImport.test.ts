/** Picking services on a Railway account's page and importing them into Services. */
import { beforeEach, expect, test, vi } from 'vitest';
import { app } from '@/server/laravel/container';
import { now } from '@/server/laravel/clock';
import { Activity } from '@/server/models/Activity';
import { ExternalService } from '@/server/models/ExternalService';
import { Integration } from '@/server/models/Integration';
import { RailwayService } from '@/server/models/RailwayService';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Storage } from '@/server/storage';
import { ActivityLine } from '@/server/support/Activity/ActivityLine';
import { RailwayImport } from '@/server/support/Integrations/Railway/RailwayImport';
import { RailwayProvider } from '@/server/support/Integrations/Railway/RailwayProvider';
import { UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, type TestResponse } from '@tests/harness';
import { FakeRailway } from '@tests/Support/FakeRailway';
import { deferredOnly } from './devnet.helpers';

type Row = Record<string, unknown>;

beforeEach(() => {
    app.instance('sleep', { usleep: () => undefined });
});

const WEB = { environment_id: 'env-shop-prod', service_id: 'svc-web' };
const DB = { environment_id: 'env-shop-prod', service_id: 'svc-db' };
const API = { environment_id: 'env-shop-prod', service_id: 'svc-api' };
const WEB_PR = { environment_id: 'env-shop-pr', service_id: 'svc-web' };
const GHOST_STAGING = { environment_id: 'env-blog-staging', service_id: 'svc-ghost' };

const ownerOf = async (workspace: Workspace): Promise<User> => (await workspace.related<User>('owner'))!;

async function rwAccount(workspace: Workspace, token: string = FakeRailway.TOKEN, label = 'Acme'): Promise<Integration> {
    return workspace.integrations().create({
        provider: 'railway',
        label,
        credentials: { token },
        fingerprint: Integration.fingerprintOf('railway', { token }),
        meta: { workspaces: 1, workspace: 'Acme', names: 'Acme' },
        status: Integration.CONNECTED,
        last_checked_at: now(),
    });
}

async function rwImport(workspace: Workspace, integration: Integration, services: unknown, as: User | null = null): Promise<TestResponse> {
    return actingAs(as ?? (await ownerOf(workspace)))
        .from(workspace.url('/integrations/' + integration.id))
        .post(workspace.url('/integrations/' + integration.id + '/railway/import'), { services });
}

async function rwAccountPage(workspace: Workspace, integration: Integration): Promise<Row> {
    const owner = await ownerOf(workspace);
    const url = workspace.url('/integrations/' + integration.id);
    const show = (await actingAs(owner).get(url)).assertOk();

    return (await deferredOnly(owner, url, show)).account as Row;
}

async function rwPage(workspace: Workspace, integration: Integration): Promise<Row> {
    return (await actingAs(await ownerOf(workspace)).get(workspace.url('/integrations/' + integration.id))).assertOk().inertiaProps() as Row;
}

const named = (name: string): Promise<ExternalService> => ExternalService.query().where('name', name).sole();

test('the account page says what’s imported and who can import, and viewers can’t', async () => {
    FakeRailway.install();
    const workspace = await WorkspaceFactory.new().create();
    const integration = await rwAccount(workspace);

    expect(await rwAccountPage(workspace, integration)).toMatchObject({ imported: {}, canImport: true });

    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: 'viewer' });
    (await rwImport(workspace, integration, [WEB], viewer)).assertForbidden();
    expect(await ExternalService.query().count()).toBe(0);
    actingAs(viewer);
    expect((await new RailwayProvider().accountPage(integration)).canImport).toBe(false);
});

test('importing two services makes them external services that show Railway’s status, with activity', async () => {
    FakeRailway.install();
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    const integration = await rwAccount(workspace);

    (await rwImport(workspace, integration, [WEB, DB]))
        .assertSessionHasNoErrors()
        .assertRedirect(workspace.url('/integrations/' + integration.id))
        .assertInertiaFlash('toast.message', 'Imported 2 services.');

    expect((await named('web')).toArray()).toMatchObject({
        workspace_id: workspace.id,
        kind: 'app',
        provider: 'Railway',
        logo: 'railway',
        url: 'https://shop.example.com',
        integration_id: integration.id,
        resource: 'env-shop-prod:svc-web',
        created_by: owner.id,
    });
    const postgres = await named('Postgres');
    expect(postgres.toArray()).toMatchObject({ kind: 'database', url: 'https://railway.com/project/prj-shop/service/svc-db?environmentId=env-shop-prod', resource: 'env-shop-prod:svc-db' });

    const web = await RailwayService.query().where('service_id', 'svc-web').sole();
    expect(web.toArray()).toMatchObject({
        workspace_id: workspace.id,
        integration_id: integration.id,
        external_service_id: (await named('web')).id,
        railway_workspace_id: 'ws-acme',
        project_id: 'prj-shop',
        project_name: 'shop',
        environment_id: 'env-shop-prod',
        environment_name: 'production',
        service_name: 'web',
        sync_error: null,
    });
    expect(web.details).toStrictEqual({
        status: 'up',
        deployment: { id: 'dep-1', status: 'SUCCESS', createdAt: '2026-12-01T10:01:00.000Z', stopped: false, canRedeploy: true, canRollback: true },
        running: { id: 'dep-1', status: 'SUCCESS', createdAt: '2026-12-01T10:01:00.000Z', stopped: false },
        source: { image: null, repo: 'acme/shop' },
        domains: ['shop.example.com', 'web-production.up.railway.app'],
        region: 'europe-west4',
        replicas: 2,
        dashboard: 'https://railway.com/project/prj-shop/service/svc-web?environmentId=env-shop-prod',
    });
    expect(web.synced_at).not.toBeNull();

    const externals = (await actingAs(owner).get(workspace.url('/services'))).assertOk().inertiaProps('externals') as Row[];
    expect(externals.map((row) => [row.name, row.kind, row.source, row.status])).toEqual([
        ['Postgres', 'database', 'integrated', 'up'],
        ['web', 'app', 'integrated', 'up'],
    ]);

    const activity = await Activity.query().where('action', 'integration.railway_import').sole();
    expect(activity.meta).toEqual({ provider: 'Railway', count: 2, names: 'web, Postgres' });
    expect(await ActivityLine.sentence(activity)).toBe(owner.name + ' imported 2 services from Acme (Railway)');
    expect(ActivityLine.describe(activity, true)).toMatchObject({ detail: 'web, Postgres', tone: 'good' });

    const account = await rwAccountPage(workspace, integration);
    expect(account.imported).toEqual({
        'env-shop-prod:svc-web': { externalServiceId: (await named('web')).id, href: workspace.url('/external-services/' + (await named('web')).id) },
        'env-shop-prod:svc-db': { externalServiceId: postgres.id, href: workspace.url('/external-services/' + postgres.id) },
    });
    expect((await rwPage(workspace, integration)).usage).toEqual(['2 services imported into Services.']);
});

test('one service is “Imported 1 service.” and reads that way in the activity log', async () => {
    FakeRailway.install();
    const workspace = await WorkspaceFactory.new().create();
    const integration = await rwAccount(workspace);

    (await rwImport(workspace, integration, [API])).assertSessionHasNoErrors().assertInertiaFlash('toast.message', 'Imported 1 service.');

    expect((await named('API')).kind).toBe('app');
    expect((await RailwayService.query().sole()).details?.status).toBe('down');
    expect(ActivityLine.describe(await Activity.query().where('action', 'integration.railway_import').sole(), false).verb).toBe('imported 1 service from');
});

test('a name another external service has gets the environment, then the project, then a number', async () => {
    FakeRailway.install();
    const workspace = await WorkspaceFactory.new().create();
    const integration = await rwAccount(workspace);
    await ExternalService.forceCreate({ workspace_id: workspace.id, name: 'web', kind: 'app' });

    (await rwImport(workspace, integration, [WEB, WEB_PR])).assertSessionHasNoErrors();

    expect((await ExternalService.query().where('integration_id', integration.id).orderBy('id').pluck('name')) as string[]).toEqual(['web (production)', 'web (shop-pr-12)']);

    const taken = new Set(['web', 'web (production)', 'web (shop, production)', 'web (shop, production) 2']);
    expect(RailwayImport.nameFor('web', 'production', 'shop', new Set())).toBe('web');
    expect(RailwayImport.nameFor('Web', 'production', 'shop', new Set(['web']))).toBe('Web (production)');
    expect(RailwayImport.nameFor('web', 'production', 'shop', new Set(['web', 'web (production)']))).toBe('web (shop, production)');
    expect(RailwayImport.nameFor('web', 'production', 'shop', taken)).toBe('web (shop, production) 3');
    // MySQL's collation takes Café and cafe as one name.
    expect(RailwayImport.nameFor('Café', 'production', 'shop', new Set(['cafe']))).toBe('Café (production)');

    // A name another import took at the same moment hits the unique index: words to try again, not an error page.
    const spy = vi.spyOn(ExternalService, 'forceCreate').mockRejectedValueOnce(Object.assign(new Error('UNIQUE constraint failed: external_services.workspace_id, external_services.name'), { code: 'SQLITE_CONSTRAINT_UNIQUE' }));
    (await rwImport(workspace, integration, [API])).assertSessionHasErrors({ services: 'Another import took one of those names just now, so nothing was imported. Try again.' });
    spy.mockRestore();
    expect(await RailwayService.query().count()).toBe(2);
});

test('a service another Railway account of the workspace imported is refused, not imported twice', async () => {
    FakeRailway.install();
    const workspace = await WorkspaceFactory.new().create();
    (await rwImport(workspace, await rwAccount(workspace), [WEB])).assertSessionHasNoErrors();

    (await rwImport(workspace, await rwAccount(workspace, FakeRailway.ACCOUNT_TOKEN, 'Railway'), [WEB, DB])).assertSessionHasErrors({ services: 'Nothing was imported. web is imported already from Acme.' });
    expect(await ExternalService.query().count()).toBe(1);
});

test('names stay within 80 characters, cutting the service’s name and never what follows it', async () => {
    const railway = FakeRailway.install();
    const long = 'a-service-with-a-very-long-name-'.repeat(3);
    railway.service('svc-long', 'prj-shop', long).instance('svc-long', 'env-shop-prod', { source: { image: 'redis:7', repo: null } });
    railway.deploy('svc-long', 'env-shop-prod', 'SUCCESS');
    const workspace = await WorkspaceFactory.new().create();
    const integration = await rwAccount(workspace);
    await ExternalService.forceCreate({ workspace_id: workspace.id, name: long.slice(0, 80), kind: 'app' });

    (await rwImport(workspace, integration, [{ environment_id: 'env-shop-prod', service_id: 'svc-long' }])).assertSessionHasNoErrors();

    const service = await ExternalService.query().where('integration_id', integration.id).sole();
    expect(service.name).toBe(long.slice(0, 80 - ' (production)'.length) + ' (production)');
    expect(service.name).toHaveLength(80);
    expect(service.kind).toBe('cache');
    expect((await RailwayService.query().sole()).service_name).toBe(long);

    expect(RailwayImport.nameFor(long, 'production', 'shop', new Set([long.slice(0, 80)]))).toHaveLength(80);
    const counted = RailwayImport.nameFor('x'.repeat(100), 'e'.repeat(50), 'p'.repeat(50), new Set(['x'.repeat(80)]));
    expect(counted).toHaveLength(80);
    const crowded = new Set<string>(['x'.repeat(80)]);
    for (let i = 0; i < 4; i++) crowded.add(RailwayImport.nameFor('x'.repeat(100), 'e'.repeat(50), 'p'.repeat(50), crowded).toLowerCase());
    expect(crowded.size).toBe(5);
    expect([...crowded].every((name) => name.length <= 80)).toBe(true);
});

test('the kind comes from the image, then the name, and a word has to stand on its own', () => {
    const cases: [string | null, string, string][] = [
        ['ghcr.io/railwayapp-templates/postgres-ssl:16', 'Postgres', 'database'],
        ['postgis/postgis:16-3.4', 'geo', 'database'],
        ['timescale/timescaledb:latest-pg16', 'metrics', 'database'],
        ['mysql:8', 'db', 'database'],
        ['mariadb:11', 'db', 'database'],
        ['mongo:7', 'docs', 'database'],
        ['clickhouse/clickhouse-server', 'events', 'database'],
        ['cockroachdb/cockroach:v23', 'crdb', 'database'],
        ['bitnami/redis:7.2', 'sessions', 'cache'],
        ['valkey/valkey:8', 'kv', 'cache'],
        ['eqalpha/keydb', 'kv', 'cache'],
        ['docker.dragonflydb.io/dragonflydb/dragonfly', 'kv', 'cache'],
        ['memcached:1.6', 'kv', 'cache'],
        ['rabbitmq:3-management', 'jobs', 'queue'],
        ['nats:2.10', 'bus', 'queue'],
        ['apache/kafka:3.7', 'stream', 'queue'],
        ['redpandadata/redpanda', 'stream', 'queue'],
        ['minio/minio', 'files', 'storage'],
        ['ghost:5', 'MySQL', 'database'],
        [null, 'Redis', 'cache'],
        [null, 'redis7', 'cache'],
        [null, 'my-redis', 'cache'],
        [null, 'MongoDB', 'database'],
        [null, 'redistribute', 'app'],
        [null, 'myredis', 'app'],
        [null, 'natsume', 'app'],
        [null, 'web', 'app'],
        ['node:20', 'api', 'app'],
        ['redis:7', 'web', 'cache'],
    ];

    for (const [image, name, kind] of cases) expect(RailwayImport.kindOf(image, name), `${image} ${name}`).toBe(kind);
});

test('a service that’s imported already is skipped, not imported twice', async () => {
    FakeRailway.install();
    const workspace = await WorkspaceFactory.new().create();
    const integration = await rwAccount(workspace);
    (await rwImport(workspace, integration, [WEB])).assertSessionHasNoErrors();

    (await rwImport(workspace, integration, [WEB, API, API])).assertSessionHasNoErrors().assertInertiaFlash('toast.message', 'Imported 1 service.');
    (await rwImport(workspace, integration, [WEB])).assertSessionHasNoErrors().assertInertiaFlash('toast.message', 'Those services are imported already.');

    expect((await ExternalService.query().orderBy('name').pluck('name')) as string[]).toEqual(['API', 'web']);
    expect(await RailwayService.query().count()).toBe(2);
    expect(((await Activity.query().where('action', 'integration.railway_import').orderBy('id').pluck('meta')) as Row[]).map((meta) => meta.count)).toEqual([1, 1]);
});

test('a service Railway doesn’t list, or in an environment the token can’t open, is refused and nothing is imported', async () => {
    const railway = FakeRailway.install();
    const workspace = await WorkspaceFactory.new().create();
    const integration = await rwAccount(workspace);
    await rwAccountPage(workspace, integration);
    const reads = railway.operations().filter((operation) => operation === 'RailwayTokenContext').length;

    (await rwImport(workspace, integration, [WEB, { environment_id: 'env-shop-prod', service_id: 'svc-gone' }])).assertSessionHasErrors({
        services: 'Nothing was imported. Railway doesn’t list svc-gone (production) for this token. Refresh the list and pick again.',
    });
    // Not in the list kept for two minutes, so it was read again once.
    expect(railway.operations().filter((operation) => operation === 'RailwayTokenContext')).toHaveLength(reads + 1);

    (await rwImport(workspace, integration, [DB, GHOST_STAGING])).assertSessionHasErrors({ services: 'Nothing was imported. This token can’t open staging in Blog.' });
    (await rwImport(workspace, integration, [{ environment_id: 'env-lab-prod', service_id: 'svc-bot' }])).assertSessionHasErrors({
        services: 'Nothing was imported. Railway doesn’t list svc-bot (env-lab-prod) for this token. Refresh the list and pick again.',
    });

    expect(await ExternalService.query().count()).toBe(0);
    expect(await RailwayService.query().count()).toBe(0);
    expect(await Activity.query().where('action', 'integration.railway_import').count()).toBe(0);
});

test('a service added at Railway since the list was read is found by reading it again', async () => {
    const railway = FakeRailway.install();
    const workspace = await WorkspaceFactory.new().create();
    const integration = await rwAccount(workspace);
    await rwAccountPage(workspace, integration);
    railway.service('svc-new', 'prj-shop', 'mailer').instance('svc-new', 'env-shop-prod');

    (await rwImport(workspace, integration, [{ environment_id: 'env-shop-prod', service_id: 'svc-new' }])).assertSessionHasNoErrors();

    expect((await named('mailer')).integration_id).toBe(integration.id);
    expect((await RailwayService.query().sole()).details?.status).toBe('unknown');
});

test('the request is checked: a list of one to 200 services, each with its ids', async () => {
    FakeRailway.install();
    const workspace = await WorkspaceFactory.new().create();
    const integration = await rwAccount(workspace);

    (await rwImport(workspace, integration, [])).assertSessionHasErrors('services');
    (await rwImport(workspace, integration, 'svc-web')).assertSessionHasErrors('services');
    (await rwImport(workspace, integration, [{ environment_id: 'env-shop-prod' }])).assertSessionHasErrors('services.0.service_id');
    (await rwImport(workspace, integration, [{ environment_id: 'env-shop-prod', service_id: 'x'.repeat(65) }])).assertSessionHasErrors('services.0.service_id');
    (await rwImport(workspace, integration, Array.from({ length: 201 }, () => WEB))).assertSessionHasErrors('services');

    expect(await ExternalService.query().count()).toBe(0);
});

test('another workspace’s account, or an account that isn’t Railway, is not found', async () => {
    FakeRailway.install();
    const workspace = await WorkspaceFactory.new().create();
    const integration = await rwAccount(workspace);
    const other = await WorkspaceFactory.new().create();

    (await actingAs(await ownerOf(other)).post(other.url('/integrations/' + integration.id + '/railway/import'), { services: [WEB] })).assertNotFound();

    const tailscale = await workspace.integrations().create({
        provider: 'tailscale',
        label: 'Tailnet',
        credentials: { token: 'tskey-api-x' },
        fingerprint: Integration.fingerprintOf('tailscale', { token: 'tskey-api-x' }),
        meta: {},
        status: Integration.CONNECTED,
    });
    (await rwImport(workspace, tailscale, [WEB])).assertNotFound();

    expect(await ExternalService.query().count()).toBe(0);
});

test('an account whose token stopped working, or a Railway that fails, imports nothing and says why', async () => {
    const railway = FakeRailway.install();
    const workspace = await WorkspaceFactory.new().create();
    const integration = await rwAccount(workspace);

    railway.failNext('RailwayTokenContext', 503).failNext('RailwayTokenContext', 503).failNext('RailwayTokenContext', 503);
    (await rwImport(workspace, integration, [WEB])).assertSessionHasErrors({ services: 'Railway isn’t answering properly right now. Try again in a few minutes.' });

    await integration.forceFill({ status: Integration.FAILING, last_error: 'Railway turned the token down.' }).save();
    const calls = railway.calls.length;
    (await rwImport(workspace, integration, [WEB])).assertSessionHasErrors({ services: 'Railway stopped taking this token. Connect it again first.' });
    expect(railway.calls).toHaveLength(calls);

    expect(await ExternalService.query().count()).toBe(0);
    expect(await RailwayService.query().count()).toBe(0);
    expect(await Activity.query().where('action', 'integration.railway_import').count()).toBe(0);
});

test('disconnecting leaves the imported services in Services, no longer tied to the account', async () => {
    FakeRailway.install();
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    const integration = await rwAccount(workspace);
    (await rwImport(workspace, integration, [WEB, DB])).assertSessionHasNoErrors();

    const page = await rwPage(workspace, integration);
    expect(page.dependents).toEqual(['2 imported services stop updating. They stay in Services until you delete them.']);
    expect(page.disconnectChoices).toEqual([{ key: 'services', label: 'Delete the imported services too', detail: '2 services and their links' }]);

    (await actingAs(owner).delete(workspace.url('/integrations/' + integration.id))).assertSessionHasErrors('confirm');
    (await actingAs(owner).delete(workspace.url('/integrations/' + integration.id), { confirm: 'Acme' }))
        .assertRedirect(workspace.url('/integrations'))
        .assertInertiaFlash('toast.message', 'Disconnected Acme. Its 2 imported services stay in Services. Nothing changed at Railway.');

    expect(await Integration.query().count()).toBe(0);
    expect(await RailwayService.query().count()).toBe(0);
    const kept = await ExternalService.query().orderBy('name').get();
    expect(kept.map((service) => [service.name, service.integration_id, service.resource, service.source()])).toEqual([
        ['Postgres', null, 'env-shop-prod:svc-db', 'placeholder'],
        ['web', null, 'env-shop-prod:svc-web', 'placeholder'],
    ]);

    // Connected again (a new token, say), importing the same service links the one that stayed.
    const again = await rwAccount(workspace);
    (await rwImport(workspace, again, [WEB])).assertSessionHasNoErrors();
    expect(await ExternalService.query().count()).toBe(2);
    expect((await named('web')).toArray()).toMatchObject({ id: kept[1].id, integration_id: again.id });
    expect((await RailwayService.query().sole()).external_service_id).toBe(kept[1].id);
});

test('disconnecting with the services ticked deletes them, their links and icons', async () => {
    FakeRailway.install();
    Storage.fake('public');
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    const integration = await rwAccount(workspace);
    await ExternalService.forceCreate({ workspace_id: workspace.id, name: 'Bucket', kind: 'storage' });
    (await rwImport(workspace, integration, [WEB, DB])).assertSessionHasNoErrors();
    const icon = `external-service-icons/${workspace.id}/web.png`;
    await Storage.disk('public').put(icon, 'png');
    await (await named('web')).forceFill({ icon_path: icon }).save();

    (await actingAs(owner).delete(workspace.url('/integrations/' + integration.id), { choices: ['services'] })).assertSessionHasErrors('confirm');
    (await actingAs(owner).delete(workspace.url('/integrations/' + integration.id), { choices: ['services'], confirm: 'Acme' }))
        .assertRedirect(workspace.url('/integrations'))
        .assertInertiaFlash('toast.message', 'Disconnected Acme and deleted 2 imported services. Nothing changed at Railway.');

    expect((await ExternalService.query().pluck('name')) as string[]).toEqual(['Bucket']);
    expect(await RailwayService.query().count()).toBe(0);
    Storage.disk('public').assertMissing(icon);
    expect(((await Activity.query().where('action', 'external_service.remove').orderBy('id').pluck('subject')) as string[]).sort()).toEqual(['Postgres', 'web']);
    expect(((await Activity.query().where('action', 'integration.disconnect').sole()).meta as Row).also).toBe('services');
});

test('an account with nothing imported says so and has nothing to tick when disconnecting', async () => {
    FakeRailway.install();
    const workspace = await WorkspaceFactory.new().create();
    const integration = await rwAccount(workspace);

    const page = await rwPage(workspace, integration);
    expect(page.usage).toEqual(['No services imported yet.']);
    expect(page.dependents).toEqual([]);
    expect(page.disconnectChoices).toEqual([]);
});

test('the token never reaches the browser, the activity log or the imported services', async () => {
    FakeRailway.install();
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    const integration = await rwAccount(workspace);
    (await rwImport(workspace, integration, [WEB, DB])).assertSessionHasNoErrors();

    const url = workspace.url('/integrations/' + integration.id);
    const show = (await actingAs(owner).get(url)).assertOk();
    const deferred = await deferredOnly(owner, url, show);
    const services = (await actingAs(owner).get(workspace.url('/services'))).assertOk();

    for (const text of [
        show.getContent(),
        JSON.stringify(deferred),
        services.getContent(),
        JSON.stringify(await Activity.query().get()),
        JSON.stringify(await ExternalService.query().get()),
        JSON.stringify(await RailwayService.query().get()),
    ]) {
        expect(text).not.toContain(FakeRailway.TOKEN);
    }
});
