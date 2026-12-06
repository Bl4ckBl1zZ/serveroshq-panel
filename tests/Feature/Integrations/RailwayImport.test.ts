/** Picking services on a Railway account's page and importing them into Services. */
import { beforeEach, expect, test, vi } from 'vitest';
import { app } from '@/server/laravel/container';
import { Activity } from '@/server/models/Activity';
import { ExternalService } from '@/server/models/ExternalService';
import { Integration } from '@/server/models/Integration';
import { RailwayService } from '@/server/models/RailwayService';
import type { Workspace } from '@/server/models/Workspace';
import { Storage } from '@/server/storage';
import { ActivityLine } from '@/server/support/Activity/ActivityLine';
import { RailwayImport } from '@/server/support/Integrations/Railway/RailwayImport';
import { WorkspaceFactory } from '@tests/factories';
import { actingAs, type TestResponse } from '@tests/harness';
import { FakeRailway } from '@tests/Support/FakeRailway';
import { ownerOf, rwAccount, rwAccountPage, type Row, UNAVAILABLE } from './railway.helpers';

beforeEach(() => {
    app.instance('sleep', { usleep: () => undefined });
});

const WEB = { environment_id: 'env-shop-prod', service_id: 'svc-web' };
const DB = { environment_id: 'env-shop-prod', service_id: 'svc-db' };
const API = { environment_id: 'env-shop-prod', service_id: 'svc-api' };

async function rwImport(workspace: Workspace, integration: Integration, services: unknown): Promise<TestResponse> {
    return actingAs(await ownerOf(workspace))
        .from(workspace.url('/integrations/' + integration.id))
        .post(workspace.url('/integrations/' + integration.id + '/railway/import'), { services });
}

const rwPage = async (workspace: Workspace, integration: Integration): Promise<Row> => (await actingAs(await ownerOf(workspace)).get(workspace.url('/integrations/' + integration.id))).assertOk().inertiaProps() as Row;

const named = (name: string): Promise<ExternalService> => ExternalService.query().where('name', name).sole();

test('importing services makes external services that show Railway’s state, with activity', async () => {
    FakeRailway.install();
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    const integration = await rwAccount(workspace);
    expect((await rwPage(workspace, integration)).usage).toEqual(['No services imported yet.']);

    (await rwImport(workspace, integration, [WEB, DB]))
        .assertSessionHasNoErrors()
        .assertRedirect(workspace.url('/integrations/' + integration.id))
        .assertInertiaFlash('toast.message', 'Imported 2 services.');

    const web = await named('web');
    const postgres = await named('Postgres');
    expect(web.toArray()).toMatchObject({ workspace_id: workspace.id, kind: 'app', provider: 'Railway', logo: 'railway', url: 'https://shop.example.com', integration_id: integration.id, resource: 'env-shop-prod:svc-web', created_by: owner.id });
    expect(postgres.toArray()).toMatchObject({ kind: 'database', url: 'https://railway.com/project/prj-shop/service/svc-db?environmentId=env-shop-prod' });

    const row = await RailwayService.query().where('service_id', 'svc-web').sole();
    expect(row.toArray()).toMatchObject({ workspace_id: workspace.id, integration_id: integration.id, external_service_id: web.id, railway_workspace_id: 'ws-acme', sync_error: null });
    expect(row.toArray()).toMatchObject({ project_id: 'prj-shop', project_name: 'shop', environment_id: 'env-shop-prod', environment_name: 'production', service_name: 'web' });
    expect(row.details).toStrictEqual({
        status: 'up', region: 'europe-west4', replicas: 2, source: { image: null, repo: 'acme/shop' }, domains: ['shop.example.com', 'web-production.up.railway.app'],
        deployment: { id: 'dep-1', status: 'SUCCESS', createdAt: '2026-12-01T10:01:00.000Z', stopped: false, canRedeploy: true, canRollback: true },
        running: { id: 'dep-1', status: 'SUCCESS', createdAt: '2026-12-01T10:01:00.000Z', stopped: false },
        dashboard: 'https://railway.com/project/prj-shop/service/svc-web?environmentId=env-shop-prod',
    });
    expect(row.synced_at).not.toBeNull();

    const externals = (await actingAs(owner).get(workspace.url('/services'))).assertOk().inertiaProps('externals') as Row[];
    expect(externals.map((external) => [external.name, external.kind, external.source, external.status])).toEqual([
        ['Postgres', 'database', 'integrated', 'up'],
        ['web', 'app', 'integrated', 'up'],
    ]);

    const activity = await Activity.query().where('action', 'integration.railway_import').sole();
    expect(activity.meta).toEqual({ provider: 'Railway', count: 2, names: 'web, Postgres' });
    expect(await ActivityLine.sentence(activity)).toBe(owner.name + ' imported 2 services from Acme (Railway)');
    expect(ActivityLine.describe(activity, true)).toMatchObject({ detail: 'web, Postgres', tone: 'good' });

    expect((await rwAccountPage(workspace, integration)).imported).toEqual({
        'env-shop-prod:svc-web': { externalServiceId: web.id, href: workspace.url('/external-services/' + web.id) },
        'env-shop-prod:svc-db': { externalServiceId: postgres.id, href: workspace.url('/external-services/' + postgres.id) },
    });
    expect((await rwPage(workspace, integration)).usage).toEqual(['2 services imported into Services.']);
});

test('a service imported already, or asked for twice, is imported once', async () => {
    FakeRailway.install();
    const workspace = await WorkspaceFactory.new().create();
    const integration = await rwAccount(workspace);
    (await rwImport(workspace, integration, [WEB])).assertSessionHasNoErrors();

    (await rwImport(workspace, integration, [WEB, API, API])).assertSessionHasNoErrors().assertInertiaFlash('toast.message', 'Imported 1 service.');
    (await rwImport(workspace, integration, [WEB])).assertSessionHasNoErrors().assertInertiaFlash('toast.message', 'Those services are imported already.');

    expect((await ExternalService.query().orderBy('name').pluck('name')) as string[]).toEqual(['API', 'web']);
    expect(await RailwayService.query().count()).toBe(2);
    const imports = await Activity.query().where('action', 'integration.railway_import').orderBy('id').get();
    expect(imports.map((activity) => (activity.meta as Row).count)).toEqual([1, 1]);
    expect(ActivityLine.describe(imports[1], false).verb).toBe('imported 1 service from');
});

test('a service another Railway account of the workspace imported is refused, so it isn’t imported or costed twice', async () => {
    FakeRailway.install();
    const workspace = await WorkspaceFactory.new().create();
    (await rwImport(workspace, await rwAccount(workspace), [WEB])).assertSessionHasNoErrors();

    (await rwImport(workspace, await rwAccount(workspace, FakeRailway.ACCOUNT_TOKEN), [DB, WEB])).assertSessionHasErrors({ services: 'Nothing was imported. web is imported already from Acme.' });

    expect(await ExternalService.query().count()).toBe(1);
    expect(await RailwayService.query().count()).toBe(1);
});

test('a name taken in Services gets the environment, then the project, then a number, within 80 characters', async () => {
    const railway = FakeRailway.install();
    const long = 'a-service-with-a-very-long-name-'.repeat(3);
    railway.service('svc-long', 'prj-shop', long, 'env-shop-prod', { source: { image: 'redis:7', repo: null } });
    const workspace = await WorkspaceFactory.new().create();
    const integration = await rwAccount(workspace);
    await ExternalService.forceCreate({ workspace_id: workspace.id, name: 'web', kind: 'app' });
    await ExternalService.forceCreate({ workspace_id: workspace.id, name: long.slice(0, 80), kind: 'app' });

    (await rwImport(workspace, integration, [WEB, { environment_id: 'env-shop-pr', service_id: 'svc-web' }, { environment_id: 'env-shop-prod', service_id: 'svc-long' }])).assertSessionHasNoErrors();

    expect((await ExternalService.query().where('integration_id', integration.id).orderBy('id').pluck('name')) as string[]).toEqual([
        'web (production)',
        'web (shop-pr-12)',
        long.slice(0, 80 - ' (production)'.length) + ' (production)',
    ]);
    expect((await RailwayService.query().where('service_id', 'svc-long').sole()).service_name).toBe(long);

    expect(RailwayImport.nameFor('web', 'production', 'shop', new Set(['web', 'web (production)']))).toBe('web (shop, production)');
    expect(RailwayImport.nameFor('web', 'production', 'shop', new Set(['web', 'web (production)', 'web (shop, production)', 'web (shop, production) 2']))).toBe('web (shop, production) 3');
    // MySQL's collation takes Café and cafe as one name.
    expect(RailwayImport.nameFor('Café', 'production', 'shop', new Set(['cafe']))).toBe('Café (production)');
    const crowded = new Set<string>(['x'.repeat(80)]);
    for (let i = 0; i < 4; i++) crowded.add(RailwayImport.nameFor('x'.repeat(100), 'e'.repeat(50), 'p'.repeat(50), crowded).toLowerCase());
    expect([crowded.size, [...crowded].every((name) => name.length <= 80)]).toEqual([5, true]);

    // A name another import took at the same moment hits the unique index: words to try again, not an error page.
    const spy = vi.spyOn(ExternalService, 'forceCreate').mockRejectedValueOnce(Object.assign(new Error('UNIQUE constraint failed: external_services.workspace_id, external_services.name'), { code: 'SQLITE_CONSTRAINT_UNIQUE' }));
    (await rwImport(workspace, integration, [API])).assertSessionHasErrors({ services: 'Another import took one of those names just now, so nothing was imported. Try again.' });
    spy.mockRestore();
    expect(await RailwayService.query().count()).toBe(3);
});

test.each<[string | null, string, string]>([
    ['ghcr.io/railwayapp-templates/postgres-ssl:16', 'Postgres', 'database'],
    ['mariadb:11', 'db', 'database'],
    ['bitnami/redis:7.2', 'sessions', 'cache'],
    ['rabbitmq:3-management', 'jobs', 'queue'],
    ['minio/minio', 'files', 'storage'],
    ['redis:7', 'web', 'cache'],
    ['node:20', 'api', 'app'],
    ['ghost:5', 'MySQL', 'database'],
    [null, 'redis7', 'cache'],
    [null, 'my-redis', 'cache'],
    [null, 'redistribute', 'app'],
    [null, 'natsume', 'app'],
])('the kind comes from the image, then the name, as a word on its own: %s %s is %s', (image, name, kind) => {
    expect(RailwayImport.kindOf(image, name)).toBe(kind);
});

test('a service the token can’t list or open is refused and nothing is imported; one added since the list was read is found', async () => {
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
    (await rwImport(workspace, integration, [DB, { environment_id: 'env-blog-staging', service_id: 'svc-ghost' }])).assertSessionHasErrors({ services: 'Nothing was imported. This token can’t open staging in Blog.' });
    (await rwImport(workspace, integration, [{ environment_id: 'env-lab-prod', service_id: 'svc-bot' }])).assertSessionHasErrors({
        services: 'Nothing was imported. Railway doesn’t list svc-bot (env-lab-prod) for this token. Refresh the list and pick again.',
    });
    railway.failNext('RailwayTokenContext', 503).failNext('RailwayTokenContext', 503).failNext('RailwayTokenContext', 503);
    (await rwImport(workspace, integration, [{ environment_id: 'env-shop-prod', service_id: 'svc-x' }])).assertSessionHasErrors({ services: UNAVAILABLE });
    expect(await ExternalService.query().count()).toBe(0);
    expect(await Activity.query().where('action', 'integration.railway_import').count()).toBe(0);

    railway.service('svc-new', 'prj-shop', 'mailer', 'env-shop-prod');
    (await rwImport(workspace, integration, [{ environment_id: 'env-shop-prod', service_id: 'svc-new' }])).assertSessionHasNoErrors();
    expect((await RailwayService.query().sole()).details?.status).toBe('unknown');
});

test.each<[string, unknown, string]>([
    ['none', [], 'services'],
    ['not a list', 'svc-web', 'services'],
    ['no service id', [{ environment_id: 'env-shop-prod' }], 'services.0.service_id'],
    ['an id too long', [{ environment_id: 'env-shop-prod', service_id: 'x'.repeat(65) }], 'services.0.service_id'],
    ['more than 200', Array.from({ length: 201 }, () => WEB), 'services'],
])('an import of %s is turned away', async (_, services, key) => {
    FakeRailway.install();
    const workspace = await WorkspaceFactory.new().create();

    (await rwImport(workspace, await rwAccount(workspace), services)).assertSessionHasErrors(key);

    expect(await ExternalService.query().count()).toBe(0);
});

test('disconnecting leaves the imported services in Services, and connecting again links the one that stayed', async () => {
    FakeRailway.install();
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    const integration = await rwAccount(workspace);
    expect(await rwPage(workspace, integration)).toMatchObject({ dependents: [], disconnectChoices: [] });
    (await rwImport(workspace, integration, [WEB, DB])).assertSessionHasNoErrors();

    expect(await rwPage(workspace, integration)).toMatchObject({
        dependents: ['2 imported services stop updating. They stay in Services until you delete them.'],
        disconnectChoices: [{ key: 'services', label: 'Delete the imported services too', detail: '2 services and their links' }],
    });
    (await actingAs(owner).delete(workspace.url('/integrations/' + integration.id))).assertSessionHasErrors('confirm');
    (await actingAs(owner).delete(workspace.url('/integrations/' + integration.id), { confirm: 'Acme' })).assertInertiaFlash(
        'toast.message',
        'Disconnected Acme. Its 2 imported services stay in Services. Nothing changed at Railway.',
    );

    expect(await RailwayService.query().count()).toBe(0);
    const kept = await ExternalService.query().orderBy('name').get();
    expect(kept.map((service) => [service.name, service.integration_id, service.resource, service.source()])).toEqual([
        ['Postgres', null, 'env-shop-prod:svc-db', 'placeholder'],
        ['web', null, 'env-shop-prod:svc-web', 'placeholder'],
    ]);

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

    (await actingAs(owner).delete(workspace.url('/integrations/' + integration.id), { choices: ['services'], confirm: 'Acme' }))
        .assertRedirect(workspace.url('/integrations'))
        .assertInertiaFlash('toast.message', 'Disconnected Acme and deleted 2 imported services. Nothing changed at Railway.');

    expect((await ExternalService.query().pluck('name')) as string[]).toEqual(['Bucket']);
    expect(await RailwayService.query().count()).toBe(0);
    Storage.disk('public').assertMissing(icon);
    expect(((await Activity.query().where('action', 'external_service.remove').pluck('subject')) as string[]).sort()).toEqual(['Postgres', 'web']);
    expect(((await Activity.query().where('action', 'integration.disconnect').sole()).meta as Row).also).toBe('services');
});
