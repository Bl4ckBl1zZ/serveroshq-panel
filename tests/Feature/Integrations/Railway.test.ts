import { beforeEach, expect, test } from 'vitest';
import { db } from '@/server/db';
import { Http } from '@/server/httpClient';
import { app } from '@/server/laravel/container';
import { now } from '@/server/laravel/clock';
import { Activity } from '@/server/models/Activity';
import { Integration } from '@/server/models/Integration';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { ActivityLine } from '@/server/support/Activity/ActivityLine';
import { IntegrationFailed } from '@/server/support/Integrations/IntegrationFailed';
import { RailwayClient } from '@/server/support/Integrations/Railway/RailwayClient';
import type { Inventory, InventoryProject } from '@/server/support/Integrations/Railway/RailwayInventory';
import { RailwayProjects, RailwayTokenContext } from '@/server/support/Integrations/Railway/RailwayQueries';
import { RailwayStatus } from '@/server/support/Integrations/Railway/RailwayStatus';
import { UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, testClient, travel, type TestResponse } from '@tests/harness';
import { FakeRailway } from '@tests/Support/FakeRailway';
import { deferredOnly } from './devnet.helpers';

type Row = Record<string, unknown>;

const REFUSED = 'Railway turned the token down. Use an account or workspace token, copied in full. Project tokens don’t work here.';

let slept: number[] = [];

beforeEach(() => {
    slept = [];
    app.instance('sleep', { usleep: (microseconds: number) => void slept.push(microseconds) });
});

const ownerOf = async (workspace: Workspace): Promise<User> => (await workspace.related<User>('owner'))!;

async function rwConnect(workspace: Workspace, token: string = FakeRailway.TOKEN, as: User | null = null): Promise<TestResponse> {
    return actingAs(as ?? (await ownerOf(workspace)))
        .from(workspace.url('/integrations'))
        .post(workspace.url('/integrations/connect/railway'), { credentials: { token } });
}

async function rwAccount(workspace: Workspace, token: string = FakeRailway.TOKEN): Promise<Integration> {
    return workspace.integrations().create({
        provider: 'railway',
        label: 'Acme',
        credentials: { token },
        fingerprint: Integration.fingerprintOf('railway', { token }),
        meta: { workspaces: 1, workspace: 'Acme', names: 'Acme' },
        status: Integration.CONNECTED,
        last_checked_at: now(),
    });
}

async function rwMember(workspace: Workspace, role: string): Promise<User> {
    const user = await UserFactory.new().create();
    await workspace.members().attach(user, { role });

    return user;
}

/** The deferred `account` prop, as the account page loads it. */
async function rwAccountPage(workspace: Workspace, integration: Integration): Promise<Row> {
    const owner = await ownerOf(workspace);
    const url = workspace.url('/integrations/' + integration.id);
    const show = (await actingAs(owner).get(url)).assertOk();

    return (await deferredOnly(owner, url, show)).account as Row;
}

const inventoryOf = (account: Row): Inventory => account.inventory as Inventory;

const projectNamed = (inventory: Inventory, name: string): InventoryProject => inventory.projects.find((project) => project.name === name)!;

test('connecting Railway with a workspace token checks it with Railway, keeps it encrypted and names the account after the workspace', async () => {
    const railway = FakeRailway.install();
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);

    (await rwConnect(workspace)).assertSessionHasNoErrors().assertRedirect();

    const integration = await Integration.query().sole();
    expect(integration.label).toBe('Acme');
    expect(integration.meta).toStrictEqual({ workspaces: 1, workspace: 'Acme', names: 'Acme' });
    expect(integration.status).toBe(Integration.CONNECTED);
    expect(integration.credential('token')).toBe(FakeRailway.TOKEN);
    expect(String((await db().selectFrom('integrations').select('credentials').executeTakeFirst())?.credentials)).not.toContain(FakeRailway.TOKEN);
    expect(railway.operations()).toEqual(['RailwayTokenContext']);
    Http.assertSent((request) => request.url() === 'https://backboard.railway.com/graphql/v2' && request.hasHeader('Authorization', 'Bearer ' + FakeRailway.TOKEN));

    const activity = await Activity.query().where('action', 'integration.connect').sole();
    expect(await ActivityLine.sentence(activity)).toBe(owner.name + ' connected Acme (Railway)');
    expect(JSON.stringify(activity.meta)).not.toContain(FakeRailway.TOKEN);

    const page = (await actingAs(owner).get(workspace.url('/integrations/' + integration.id))).assertOk();
    expect((page.inertiaProps('integration') as Row).summary).toBe('Services in Acme');
    expect((page.inertiaProps('integration') as Row).facts).toEqual([{ label: 'Workspaces', value: 'Acme' }]);
    expect(((page.inertiaProps('provider') as Row).capabilities as Row[]).map((capability) => capability.key)).toEqual(['import_services', 'service_usage', 'manage_services', 'create_services']);
});

test('an account token that sees two workspaces is called Railway and says how many it reaches', async () => {
    FakeRailway.install();
    const workspace = await WorkspaceFactory.new().create();

    (await rwConnect(workspace, FakeRailway.ACCOUNT_TOKEN)).assertSessionHasNoErrors();

    const integration = await Integration.query().sole();
    expect(integration.label).toBe('Railway');
    expect(integration.meta).toStrictEqual({ workspaces: 2, workspace: null, names: 'Acme, Side projects' });
    const props = (await actingAs(await ownerOf(workspace)).get(workspace.url('/integrations'))).assertOk().inertiaProps() as Row;
    expect((props.connections as Row[]).find((row) => row.key === 'integration-' + integration.id)).toMatchObject({ name: 'Railway', logo: 'railway', detail: 'Services in 2 workspaces' });
    expect((props.integrations as Row[]).find((row) => row.key === 'railway')).toMatchObject({ connected: true, category: 'cloud', tags: ['Services', 'Usage'] });
});

test('a token Railway turns down is never saved, and the form says project tokens don’t work', async () => {
    const railway = FakeRailway.install();
    const workspace = await WorkspaceFactory.new().create();

    (await rwConnect(workspace, FakeRailway.PROJECT_TOKEN)).assertSessionHasErrors({ 'credentials.token': REFUSED });
    (await rwConnect(workspace, 'short')).assertSessionHasErrors('credentials.token');
    (await rwConnect(workspace, 'has a space in it 0123456789')).assertSessionHasErrors('credentials.token');

    expect(await Integration.query().count()).toBe(0);
    expect(await Activity.query().where('action', 'like', 'integration.%').count()).toBe(0);
    expect(railway.operations()).toEqual(['RailwayTokenContext']);
});

test('a token that sees no workspace isn’t connected', async () => {
    const railway = FakeRailway.install();
    railway.grant(FakeRailway.TOKEN, []);
    const workspace = await WorkspaceFactory.new().create();

    (await rwConnect(workspace)).assertSessionHasErrors({
        'credentials.token': 'This token can’t see any Railway workspace. Use an account token, or a token made for the workspace you want to import from.',
    });

    expect(await Integration.query().count()).toBe(0);
});

test('only people who manage machines connect Railway or open its account', async () => {
    const railway = FakeRailway.install();
    const workspace = await WorkspaceFactory.new().create();
    const integration = await rwAccount(workspace);
    const viewer = await rwMember(workspace, 'viewer');

    (await rwConnect(workspace, FakeRailway.ACCOUNT_TOKEN, viewer)).assertForbidden();
    (await actingAs(viewer).get(workspace.url('/integrations/' + integration.id))).assertForbidden();
    (await actingAs(viewer).post(workspace.url('/integrations/' + integration.id + '/check'))).assertForbidden();

    const props = (await actingAs(viewer).get(workspace.url('/integrations'))).assertOk().inertiaProps() as Row;
    expect(props.providers).not.toHaveProperty('railway');
    expect(railway.calls).toEqual([]);

    const other = await WorkspaceFactory.new().create();
    (await actingAs(await ownerOf(other)).get(other.url('/integrations/' + integration.id))).assertNotFound();
});

test('Check again marks a revoked token as failing', async () => {
    const railway = FakeRailway.install();
    const workspace = await WorkspaceFactory.new().create();
    const integration = await rwAccount(workspace);
    railway.revoke(FakeRailway.TOKEN);

    (await actingAs(await ownerOf(workspace)).post(workspace.url('/integrations/' + integration.id + '/check'))).assertRedirect();

    await integration.refresh();
    expect(integration.status).toBe(Integration.FAILING);
    expect(integration.last_error).toBe(REFUSED);
});

test('the account page lists every project and service the token can see, in order and with their state', async () => {
    const railway = FakeRailway.install();
    const workspace = await WorkspaceFactory.new().create();
    const integration = await rwAccount(workspace);

    const account = await rwAccountPage(workspace, integration);

    expect(account.kind).toBe('railway');
    expect(account.error).toBeNull();
    const inventory = inventoryOf(account);
    expect(inventory.workspaces).toEqual([{ id: 'ws-acme', name: 'Acme' }]);
    expect(inventory.projects.map((project) => project.name)).toEqual(['Blog', 'shop']);
    expect(inventory.more).toBe(false);
    expect(Number.isNaN(Date.parse(inventory.fetchedAt))).toBe(false);

    const shop = projectNamed(inventory, 'shop');
    expect(shop).toMatchObject({ id: 'prj-shop', url: 'https://railway.com/project/prj-shop', workspace: { id: 'ws-acme', name: 'Acme' }, more: false });
    expect(shop.environments.map((environment) => [environment.name, environment.ephemeral, environment.canAccess])).toEqual([
        ['production', false, true],
        ['shop-pr-12', true, true],
    ]);
    const production = shop.environments[0].services;
    expect(production.map((service) => [service.name, service.status])).toEqual([
        ['API', 'down'],
        ['cron', 'unknown'],
        ['Postgres', 'up'],
        ['web', 'up'],
        ['worker', 'pending'],
    ]);
    expect(production.find((service) => service.name === 'web')).toStrictEqual({
        serviceId: 'svc-web',
        environmentId: 'env-shop-prod',
        projectId: 'prj-shop',
        name: 'web',
        status: 'up',
        deployment: { id: 'dep-1', status: 'SUCCESS', createdAt: '2026-12-01T10:01:00.000Z', stopped: false, canRedeploy: true, canRollback: true },
        running: { id: 'dep-1', status: 'SUCCESS', createdAt: '2026-12-01T10:01:00.000Z', stopped: false },
        source: { image: null, repo: 'acme/shop' },
        domains: ['shop.example.com', 'web-production.up.railway.app'],
        region: 'europe-west4',
        replicas: 2,
        url: 'https://railway.com/project/prj-shop/service/svc-web?environmentId=env-shop-prod',
    });
    expect(production.find((service) => service.name === 'cron')).toMatchObject({ deployment: null, source: null, domains: [], region: null, replicas: null });
    expect(production.find((service) => service.name === 'Postgres')!.source).toEqual({ image: 'ghcr.io/railwayapp-templates/postgres-ssl:16', repo: null });
    expect(shop.environments[1].services.map((service) => [service.name, service.status, service.url])).toEqual([
        ['web', 'pending', 'https://railway.com/project/prj-shop/service/svc-web?environmentId=env-shop-pr'],
    ]);

    // Blog has a staging environment the token can't open: production is read on its own, staging listed empty.
    const blog = projectNamed(inventory, 'Blog');
    expect(blog.environments.map((environment) => [environment.name, environment.canAccess, environment.services.map((service) => [service.name, service.status])])).toEqual([
        [
            'production',
            true,
            [
                ['ghost', 'paused'],
                ['MySQL', 'paused'],
            ],
        ],
        ['staging', false, []],
    ]);

    expect([...railway.operations()].sort()).toEqual(['RailwayEnvironmentDetail', 'RailwayProjectDetail', 'RailwayProjects', 'RailwayTokenContext']);
    expect(railway.calls.find((call) => call.operation === 'RailwayEnvironmentDetail')!.variables).toEqual({ projectId: 'prj-blog', environmentId: 'env-blog-prod' });
});

test('an account token lists both workspaces, each one’s projects together', async () => {
    FakeRailway.install();
    const workspace = await WorkspaceFactory.new().create();
    const integration = await rwAccount(workspace, FakeRailway.ACCOUNT_TOKEN);

    const inventory = inventoryOf(await rwAccountPage(workspace, integration));

    expect(inventory.workspaces.map((w) => w.name)).toEqual(['Acme', 'Side projects']);
    expect(inventory.projects.map((project) => [project.workspace.name, project.name])).toEqual([
        ['Acme', 'Blog'],
        ['Acme', 'shop'],
        ['Side projects', 'Lab'],
    ]);
    expect(projectNamed(inventory, 'Lab').environments[0].services[0]).toMatchObject({ name: 'bot', status: 'down' });
});

test('projects come a page of 50 at a time, with no more than four requests at once', async () => {
    const railway = FakeRailway.install().manyProjects(50);
    const workspace = await WorkspaceFactory.new().create();
    const integration = await rwAccount(workspace);

    const inventory = inventoryOf(await rwAccountPage(workspace, integration));

    expect(inventory.projects).toHaveLength(52);
    expect(inventory.projects.slice(0, 3).map((project) => project.name)).toEqual(['Blog', 'Project 001', 'Project 002']);
    expect(inventory.projects.at(-1)!.name).toBe('shop');
    expect(inventory.more).toBe(false);
    expect(railway.calls.filter((call) => call.operation === 'RailwayProjects').map((call) => call.variables)).toEqual([
        { workspaceId: 'ws-acme', after: null },
        { workspaceId: 'ws-acme', after: 'cursor:49' },
    ]);
    expect(railway.maxInFlight).toBe(4);
});

test('a workspace with more projects than four pages lists the first 200 and says there are more', async () => {
    const railway = FakeRailway.install().manyProjects(199);
    const workspace = await WorkspaceFactory.new().create();
    const integration = await rwAccount(workspace);

    const inventory = inventoryOf(await rwAccountPage(workspace, integration));

    expect(inventory.projects).toHaveLength(200);
    expect(inventory.more).toBe(true);
    expect(railway.operations().filter((operation) => operation === 'RailwayProjects')).toHaveLength(4);
});

test('the list is kept for two minutes, and Check again reads it fresh', async () => {
    const railway = FakeRailway.install();
    const workspace = await WorkspaceFactory.new().create();
    const integration = await rwAccount(workspace);

    await rwAccountPage(workspace, integration);
    const reads = railway.calls.length;
    railway.deploy('svc-api', 'env-shop-prod', 'SUCCESS');

    const cached = inventoryOf(await rwAccountPage(workspace, integration));
    expect(railway.calls.length).toBe(reads);
    expect(projectNamed(cached, 'shop').environments[0].services[0]).toMatchObject({ name: 'API', status: 'down' });

    (await actingAs(await ownerOf(workspace)).post(workspace.url('/integrations/' + integration.id + '/check'))).assertRedirect();
    const fresh = inventoryOf(await rwAccountPage(workspace, integration));
    expect(railway.calls.length).toBeGreaterThan(reads + 1);
    expect(projectNamed(fresh, 'shop').environments[0].services[0]).toMatchObject({ name: 'API', status: 'up' });

    // The page's Refresh reads it again, unless the kept copy is under 30 seconds old.
    railway.deploy('svc-api', 'env-shop-prod', 'CRASHED');
    const refreshed = async (): Promise<Inventory> => {
        testClient().withHeaders({ 'X-ServerOS-Refresh': 'account' });
        try {
            return inventoryOf(await rwAccountPage(workspace, integration));
        } finally {
            testClient().withoutHeader('X-ServerOS-Refresh');
        }
    };
    expect(projectNamed(await refreshed(), 'shop').environments[0].services[0].status).toBe('up');
    travel(31).seconds();
    expect(projectNamed(await refreshed(), 'shop').environments[0].services[0].status).toBe('down');
});

test('when Railway fails, the account page says why instead of failing', async () => {
    const railway = FakeRailway.install();
    railway.failNext('RailwayProjects', 503).failNext('RailwayProjects', 503).failNext('RailwayProjects', 503);
    const workspace = await WorkspaceFactory.new().create();
    const integration = await rwAccount(workspace);

    const account = await rwAccountPage(workspace, integration);

    expect(account).toEqual({ kind: 'railway', inventory: null, error: 'Railway isn’t answering properly right now. Try again in a few minutes.', imported: {}, canImport: true, create: null });
    expect(railway.operations().filter((operation) => operation === 'RailwayProjects')).toHaveLength(3);

    railway.revoke(FakeRailway.TOKEN);
    expect((await rwAccountPage(workspace, integration)).error).toBe('Railway says this token can’t reach that. Use an account token, or a workspace token that can see it.');
});

test('a rate limit is waited out and tried again', async () => {
    const railway = FakeRailway.install();
    railway.failNext('RailwayTokenContext', 429, null, { 'Retry-After': '2' });
    const workspace = await WorkspaceFactory.new().create();
    const integration = await rwAccount(workspace);

    const account = await rwAccountPage(workspace, integration);

    expect(account.error).toBeNull();
    expect(inventoryOf(account).projects).toHaveLength(2);
    expect(railway.operations().slice(0, 2)).toEqual(['RailwayTokenContext', 'RailwayTokenContext']);
    expect(slept).toContain(2_000_000);
});

test('the token never reaches the browser, the activity log or the account’s JSON', async () => {
    FakeRailway.install();
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    (await rwConnect(workspace)).assertSessionHasNoErrors();
    const integration = await Integration.query().sole();

    const index = (await actingAs(owner).get(workspace.url('/integrations'))).assertOk();
    const url = workspace.url('/integrations/' + integration.id);
    const show = (await actingAs(owner).get(url)).assertOk();
    const deferred = await deferredOnly(owner, url, show);

    expect(inventoryOf(deferred.account as Row).projects).toHaveLength(2);
    for (const text of [index.getContent(), show.getContent(), JSON.stringify(deferred), JSON.stringify(await Activity.query().get()), JSON.stringify(integration)]) {
        expect(text).not.toContain(FakeRailway.TOKEN);
    }
});

test('queries are tried again after a server error or a dropped connection, and mutations only after a rate limit, even sent together', async () => {
    const railway = FakeRailway.install();
    const client = new RailwayClient(FakeRailway.TOKEN);
    const mutation = 'mutation RailwayTestRestart($id: String!) { deploymentRestart(id: $id) }';
    railway.failNext('RailwayTokenContext', 0).failNext('RailwayTestRestart', 502);

    const [query, mutate] = await Promise.allSettled([client.query(RailwayTokenContext), client.mutate(mutation, { id: 'dep-1' })]);

    expect(query.status === 'fulfilled' && query.value).toEqual({ apiToken: { workspaces: [{ id: 'ws-acme', name: 'Acme' }] } });
    expect(mutate.status === 'rejected' && mutate.reason).toBeInstanceOf(IntegrationFailed);
    expect((mutate as PromiseRejectedResult).reason.reason).toBe(IntegrationFailed.UNAVAILABLE);
    expect(railway.operations().filter((operation) => operation === 'RailwayTokenContext')).toHaveLength(2);
    expect(railway.operations().filter((operation) => operation === 'RailwayTestRestart')).toHaveLength(1);

    railway.failNext('RailwayTestRestart', 429);
    await expect(client.mutate(mutation, { id: 'dep-1' })).rejects.toMatchObject({ reason: IntegrationFailed.INVALID, message: 'Railway said: Unknown operation "RailwayTestRestart".' });
    expect(railway.operations().filter((operation) => operation === 'RailwayTestRestart')).toHaveLength(3);
});

test('Railway’s errors become words a person can act on', async () => {
    const railway = FakeRailway.install();
    const client = new RailwayClient(FakeRailway.TOKEN);

    await expect(client.query(RailwayProjects, { workspaceId: 'ws-side' })).rejects.toMatchObject({ reason: IntegrationFailed.PERMISSION });
    railway.failNext('RailwayProjects', 200, { errors: [{ message: 'Project not found', extensions: { code: 'INTERNAL_SERVER_ERROR' }, traceId: '123' }], data: null });
    await expect(client.query(RailwayProjects, { workspaceId: 'ws-acme' })).rejects.toMatchObject({ reason: IntegrationFailed.NOT_FOUND, message: 'Railway can’t find it. It may have been deleted there.' });
    railway.failNext('RailwayProjects', 400, { errors: [{ message: 'Variable "$workspaceId" of required type "String!" was not provided.', extensions: { code: 'BAD_USER_INPUT' }, traceId: '456' }] });
    const invalid = await client.query(RailwayProjects, {}).catch((e: IntegrationFailed) => e);
    expect(invalid).toMatchObject({ reason: IntegrationFailed.INVALID, status: 400, message: 'Railway said: Variable "$workspaceId" of required type "String!" was not provided.' });
    expect((invalid as Error).message).not.toContain('456');
    railway.failNext('RailwayProjects', 429, null, { 'Retry-After': '3600' });
    await expect(client.query(RailwayProjects, { workspaceId: 'ws-acme' })).rejects.toMatchObject({ reason: IntegrationFailed.RATE_LIMITED });

    await expect(client.query('mutation RailwayX { x }')).rejects.toThrow('only runs queries');
    await expect(client.mutate(RailwayTokenContext)).rejects.toThrow('only runs mutations');
});

test('a service’s state comes from its latest deployment', () => {
    const cases: [Parameters<typeof RailwayStatus.of>[0], string][] = [
        [null, 'unknown'],
        [{ status: 'SUCCESS', deploymentStopped: true }, 'paused'],
        [{ status: 'CRASHED', stopped: true }, 'paused'],
        [{ status: 'SUCCESS' }, 'up'],
        ...['SLEEPING', 'REMOVED', 'REMOVING'].map((status): [{ status: string }, string] => [{ status }, 'paused']),
        ...['CRASHED', 'FAILED'].map((status): [{ status: string }, string] => [{ status }, 'down']),
        ...['BUILDING', 'DEPLOYING', 'INITIALIZING', 'QUEUED', 'WAITING', 'NEEDS_APPROVAL'].map((status): [{ status: string }, string] => [{ status }, 'pending']),
        [{ status: 'SKIPPED' }, 'unknown'],
        [{ status: 'SOMETHING_NEW' }, 'unknown'],
    ];

    for (const [deployment, status] of cases) expect(RailwayStatus.of(deployment), JSON.stringify(deployment)).toBe(status);

    // A newer deploy that failed, was cancelled or is still building doesn't hide the one running.
    const running = RailwayStatus.running([{ status: 'REMOVED', createdAt: '2026-12-03' }, { status: 'SUCCESS', createdAt: '2026-12-02' }, { status: 'SUCCESS', createdAt: '2026-12-01' }]);
    expect(running).toEqual({ status: 'SUCCESS', createdAt: '2026-12-02' });
    expect(['FAILED', 'REMOVED', 'BUILDING'].map((status) => RailwayStatus.ofService({ status }, running))).toEqual(['up', 'up', 'pending']);
    expect(RailwayStatus.ofService({ status: 'FAILED' }, { status: 'CRASHED' })).toBe('down');
});
