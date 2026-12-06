/** Connecting Railway, the account page's list of what the token sees, and how the client talks to Railway. */
import { beforeEach, expect, test } from 'vitest';
import { app } from '@/server/laravel/container';
import { Activity } from '@/server/models/Activity';
import { Integration } from '@/server/models/Integration';
import type { Workspace } from '@/server/models/Workspace';
import { ActivityLine } from '@/server/support/Activity/ActivityLine';
import { IntegrationFailed } from '@/server/support/Integrations/IntegrationFailed';
import { RailwayClient } from '@/server/support/Integrations/Railway/RailwayClient';
import type { Inventory, InventoryProject } from '@/server/support/Integrations/Railway/RailwayInventory';
import { RailwayProjects, RailwayRestartDeployment, RailwayTokenContext } from '@/server/support/Integrations/Railway/RailwayQueries';
import { RailwayStatus, type RailwayDeploymentState } from '@/server/support/Integrations/Railway/RailwayStatus';
import { WorkspaceFactory } from '@tests/factories';
import { actingAs, travel, type TestResponse } from '@tests/harness';
import { FakeRailway } from '@tests/Support/FakeRailway';
import { ownerOf, REFUSED, rwAccount, rwAccountPage, type Row, UNAVAILABLE, UNREACHABLE } from './railway.helpers';

let slept: number[] = [];

beforeEach(() => {
    slept = [];
    app.instance('sleep', { usleep: (microseconds: number) => void slept.push(microseconds) });
});

async function connect(workspace: Workspace, token: string): Promise<TestResponse> {
    return actingAs(await ownerOf(workspace))
        .from(workspace.url('/integrations'))
        .post(workspace.url('/integrations/connect/railway'), { credentials: { token } });
}

const inventoryOf = async (workspace: Workspace, integration: Integration, refresh = false): Promise<Inventory> => (await rwAccountPage(workspace, integration, refresh)).inventory as Inventory;

const project = (inventory: Inventory, name: string): InventoryProject => inventory.projects.find((p) => p.name === name)!;

test('connecting checks the token with Railway and names the account after the one workspace it reaches, or Railway for several', async () => {
    const railway = FakeRailway.install();
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);

    (await connect(workspace, FakeRailway.TOKEN)).assertSessionHasNoErrors().assertRedirect();

    const integration = await Integration.query().sole();
    expect([integration.label, integration.meta, integration.status]).toEqual(['Acme', { workspaces: 1, workspace: 'Acme', names: 'Acme' }, Integration.CONNECTED]);
    expect(integration.credential('token')).toBe(FakeRailway.TOKEN);
    expect(railway.operations()).toEqual(['RailwayTokenContext']);
    expect(await ActivityLine.sentence(await Activity.query().where('action', 'integration.connect').sole())).toBe(owner.name + ' connected Acme (Railway)');
    const page = (await actingAs(owner).get(workspace.url('/integrations/' + integration.id))).assertOk();
    expect(page.inertiaProps('integration')).toMatchObject({ summary: 'Services in Acme', facts: [{ label: 'Workspaces', value: 'Acme' }] });
    expect(((page.inertiaProps('provider') as Row).capabilities as Row[]).map((capability) => capability.key)).toEqual(['import_services', 'service_usage', 'manage_services', 'create_services']);

    const other = await WorkspaceFactory.new().create();
    (await connect(other, FakeRailway.ACCOUNT_TOKEN)).assertSessionHasNoErrors();
    const account = await Integration.query().where('workspace_id', other.id).sole();
    expect([account.label, account.meta]).toEqual(['Railway', { workspaces: 2, workspace: null, names: 'Acme, Side projects' }]);
    const props = (await actingAs(await ownerOf(other)).get(other.url('/integrations'))).assertOk().inertiaProps() as Row;
    expect((props.connections as Row[]).find((row) => row.key === 'integration-' + account.id)).toMatchObject({ name: 'Railway', logo: 'railway', detail: 'Services in 2 workspaces' });
});

test('a second Railway account can be connected beside the first, and the Integrations page offers it from the first one on', async () => {
    FakeRailway.install();
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    const action = async (): Promise<unknown> =>
        (((await actingAs(owner).get(workspace.url('/integrations'))).assertOk().inertiaProps() as Row).integrations as Row[]).find((row) => row.key === 'railway')!.action;

    (await connect(workspace, FakeRailway.TOKEN)).assertSessionHasNoErrors();
    const first = await Integration.query().sole();
    expect(await action()).toStrictEqual({ label: 'Manage', connect: 'railway', accounts: [{ id: first.id, label: 'Acme', href: '/integrations/' + first.id }] });

    (await connect(workspace, FakeRailway.TOKEN)).assertSessionHasErrors({ 'credentials.token': 'This account is connected already, as Acme.' });
    (await connect(workspace, FakeRailway.ACCOUNT_TOKEN)).assertSessionHasNoErrors();
    const second = await Integration.query().whereKeyNot(first.id).sole();
    expect(second.label).toBe('Railway');
    expect(await action()).toStrictEqual({
        label: 'Manage',
        connect: 'railway',
        accounts: [
            { id: first.id, label: 'Acme', href: '/integrations/' + first.id },
            { id: second.id, label: 'Railway', href: '/integrations/' + second.id },
        ],
    });
});

test('a token Railway turns down, one that sees no workspace, or one that isn’t a token is never saved', async () => {
    const railway = FakeRailway.install();
    railway.tokens.set('rw-empty-0123456789abcdef', []);
    const workspace = await WorkspaceFactory.new().create();

    (await connect(workspace, FakeRailway.PROJECT_TOKEN)).assertSessionHasErrors({ 'credentials.token': REFUSED });
    (await connect(workspace, 'rw-empty-0123456789abcdef')).assertSessionHasErrors({
        'credentials.token': 'This token can’t see any Railway workspace. Use an account token, or a token made for the workspace you want to import from.',
    });
    (await connect(workspace, 'short')).assertSessionHasErrors('credentials.token');
    (await connect(workspace, 'has a space in it 0123456789')).assertSessionHasErrors('credentials.token');

    expect(await Integration.query().count()).toBe(0);
    expect(railway.operations()).toEqual(['RailwayTokenContext', 'RailwayTokenContext']);
});

test('the account page lists each workspace’s projects and services in order, with the state of the deployment that runs', async () => {
    const railway = FakeRailway.install();
    // A newer deploy of web failed: the one before it still serves.
    railway.deploy('svc-web', 'env-shop-prod', 'FAILED');
    const workspace = await WorkspaceFactory.new().create();
    const integration = await rwAccount(workspace, FakeRailway.ACCOUNT_TOKEN);

    const account = await rwAccountPage(workspace, integration);

    expect([account.kind, account.error, account.canImport]).toEqual(['railway', null, true]);
    const inventory = account.inventory as Inventory;
    expect(inventory.workspaces.map((w) => w.name)).toEqual(['Acme', 'Side projects']);
    expect(inventory.projects.map((p) => [p.workspace.name, p.name])).toEqual([
        ['Acme', 'Blog'],
        ['Acme', 'shop'],
        ['Side projects', 'Lab'],
    ]);
    expect(inventory.more).toBe(false);

    const shop = project(inventory, 'shop');
    expect(shop.environments.map((e) => [e.name, e.ephemeral, e.services.map((service) => [service.name, service.status])])).toEqual([
        ['production', false, [['API', 'down'], ['cron', 'unknown'], ['Postgres', 'up'], ['web', 'up']]],
        ['shop-pr-12', true, [['web', 'pending']]],
    ]);
    expect(shop.environments[0].services[3]).toStrictEqual({
        serviceId: 'svc-web', environmentId: 'env-shop-prod', projectId: 'prj-shop', name: 'web', status: 'up', region: 'europe-west4', replicas: 2,
        deployment: { id: 'dep-7', status: 'FAILED', createdAt: '2026-12-01T10:07:00.000Z', stopped: false, canRedeploy: true, canRollback: false },
        running: { id: 'dep-1', status: 'SUCCESS', createdAt: '2026-12-01T10:01:00.000Z', stopped: false },
        source: { image: null, repo: 'acme/shop' },
        domains: ['shop.example.com', 'web-production.up.railway.app'],
        url: 'https://railway.com/project/prj-shop/service/svc-web?environmentId=env-shop-prod',
    });
    expect(shop.environments[0].services[1]).toMatchObject({ deployment: null, running: null, source: null, region: null, replicas: null });

    // Blog's staging is closed to the token: production is read on its own, staging listed empty.
    expect(project(inventory, 'Blog').environments.map((e) => [e.name, e.canAccess, e.services.map((service) => service.name)])).toEqual([
        ['production', true, ['ghost']],
        ['staging', false, []],
    ]);
    expect(railway.calls.filter((call) => call.operation === 'RailwayEnvironmentDetail').map((call) => call.variables)).toEqual([{ projectId: 'prj-blog', environmentId: 'env-blog-prod' }]);
});

test('projects come a page at a time, four pages at most, and never more than four requests at once', async () => {
    const railway = FakeRailway.install().moreProjects(4);
    railway.perPage = 1;
    const workspace = await WorkspaceFactory.new().create();

    const inventory = await inventoryOf(workspace, await rwAccount(workspace));

    expect(inventory.projects.map((p) => p.name)).toEqual(['Blog', 'Project 1', 'Project 2', 'shop']);
    expect(inventory.more).toBe(true);
    expect(railway.calls.filter((call) => call.operation === 'RailwayProjects').map((call) => call.variables.after)).toEqual([null, 'cursor:0', 'cursor:1', 'cursor:2']);
    expect(railway.maxInFlight).toBe(4);
});

test('the list is kept two minutes; Check again reads it fresh and marks a revoked token failing, and Refresh reads it unless it’s under 30 seconds old', async () => {
    const railway = FakeRailway.install();
    const workspace = await WorkspaceFactory.new().create();
    const integration = await rwAccount(workspace);
    const api = async (refresh = false) => project(await inventoryOf(workspace, integration, refresh), 'shop').environments[0].services[0].status;
    const check = async () => (await actingAs(await ownerOf(workspace)).post(workspace.url('/integrations/' + integration.id + '/check'))).assertRedirect();

    expect(await api()).toBe('down');
    const reads = railway.calls.length;
    railway.deploy('svc-api', 'env-shop-prod', 'SUCCESS');
    expect(await api()).toBe('down');
    expect(railway.calls).toHaveLength(reads);

    await check();
    expect(await api()).toBe('up');

    railway.deploy('svc-api', 'env-shop-prod', 'CRASHED');
    expect(await api(true)).toBe('up');
    travel(31).seconds();
    expect(await api(true)).toBe('down');

    railway.tokens.delete(FakeRailway.TOKEN);
    await check();
    await integration.refresh();
    expect([integration.status, integration.last_error]).toEqual([Integration.FAILING, REFUSED]);
});

test('when Railway fails, the account page says why instead of failing', async () => {
    const railway = FakeRailway.install();
    railway.failNext('RailwayProjects', 503).failNext('RailwayProjects', 503).failNext('RailwayProjects', 503);
    const workspace = await WorkspaceFactory.new().create();
    const integration = await rwAccount(workspace);

    expect(await rwAccountPage(workspace, integration)).toEqual({ kind: 'railway', inventory: null, error: UNAVAILABLE, imported: {}, canImport: true, create: null });
    expect(railway.operations().filter((operation) => operation === 'RailwayProjects')).toHaveLength(3);
});

test('queries are tried again after a dropped connection, a server error or a short rate limit; mutations only after a rate limit', async () => {
    const railway = FakeRailway.install();
    const client = new RailwayClient(FakeRailway.TOKEN);
    railway.failNext('RailwayTokenContext', 0).failNext('RailwayTokenContext', 503);
    railway.failNext('RailwayProjects', 429, null, { 'Retry-After': '2' });
    railway.failNext('RailwayRestartDeployment', 502);

    expect(await client.query(RailwayTokenContext)).toEqual({ apiToken: { workspaces: [{ id: 'ws-acme', name: 'Acme' }] } });
    expect(await client.query(RailwayProjects, { workspaceId: 'ws-acme' })).toHaveProperty('projects');
    expect(slept).toContain(2_000_000);
    await expect(client.mutate(RailwayRestartDeployment, { id: 'dep-1' })).rejects.toMatchObject({ reason: IntegrationFailed.UNAVAILABLE });
    expect(railway.operations().filter((operation) => operation === 'RailwayRestartDeployment')).toHaveLength(1);

    railway.failNext('RailwayRestartDeployment', 429);
    expect(await client.mutate(RailwayRestartDeployment, { id: 'dep-1' })).toEqual({ deploymentRestart: true });
    expect(railway.operations().filter((operation) => operation === 'RailwayRestartDeployment')).toHaveLength(3);

    await expect(client.query(RailwayRestartDeployment)).rejects.toThrow('only runs queries');
    await expect(client.mutate(RailwayTokenContext)).rejects.toThrow('only runs mutations');
});

test.each<[string, number, Row | null, Row]>([
    ['Not Authorized', 200, null, { reason: IntegrationFailed.PERMISSION, message: UNREACHABLE }],
    ['not found', 200, { errors: [{ message: 'Project not found' }], data: null }, { reason: IntegrationFailed.NOT_FOUND, message: 'Railway can’t find it. It may have been deleted there.' }],
    ['a document it turned down', 400, { errors: [{ message: 'Variable "$workspaceId" was not provided.', traceId: '456' }] }, { reason: IntegrationFailed.INVALID, status: 400, message: 'Railway said: Variable "$workspaceId" was not provided.' }],
    ['a long rate limit', 429, null, { reason: IntegrationFailed.RATE_LIMITED }],
])('Railway’s %s becomes words a person can act on', async (_, status, body, expected) => {
    const railway = FakeRailway.install();
    if (status !== 200 || body !== null) railway.failNext('RailwayProjects', status, body, { 'Retry-After': '3600' });

    await expect(new RailwayClient(FakeRailway.TOKEN).query(RailwayProjects, { workspaceId: 'ws-side' })).rejects.toMatchObject(expected);
});

test.each<[RailwayDeploymentState | null, string]>([
    [null, 'unknown'],
    [{ status: 'SUCCESS' }, 'up'],
    [{ status: 'SUCCESS', deploymentStopped: true }, 'paused'],
    [{ status: 'CRASHED', stopped: true }, 'paused'],
    [{ status: 'SLEEPING' }, 'paused'],
    [{ status: 'REMOVED' }, 'paused'],
    [{ status: 'CRASHED' }, 'down'],
    [{ status: 'FAILED' }, 'down'],
    [{ status: 'BUILDING' }, 'pending'],
    [{ status: 'QUEUED' }, 'pending'],
    [{ status: 'NEEDS_APPROVAL' }, 'pending'],
    [{ status: 'SKIPPED' }, 'unknown'],
    [{ status: 'SOMETHING_NEW' }, 'unknown'],
])('a deployment %j is %s', (deployment, status) => {
    expect(RailwayStatus.of(deployment)).toBe(status);
});

test('a service’s state is the deployment it runs, unless a newer one is on its way', () => {
    const running = RailwayStatus.running([
        { status: 'REMOVED', createdAt: '2026-12-03' },
        { status: 'SUCCESS', createdAt: '2026-12-02' },
        { status: 'SUCCESS', createdAt: '2026-12-01' },
    ]);

    expect(running).toEqual({ status: 'SUCCESS', createdAt: '2026-12-02' });
    expect(['FAILED', 'REMOVED', 'BUILDING'].map((status) => RailwayStatus.ofService({ status }, running))).toEqual(['up', 'up', 'pending']);
    expect(RailwayStatus.ofService({ status: 'FAILED' }, { status: 'CRASHED' })).toBe('down');
    expect(RailwayStatus.ofService({ status: 'FAILED' }, null)).toBe('down');
});
