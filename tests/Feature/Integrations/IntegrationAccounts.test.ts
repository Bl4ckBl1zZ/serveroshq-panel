/** tests/Feature/Integrations/IntegrationAccountsTest.php */
import { beforeEach, expect, test } from 'vitest';
import { db } from '@/server/db';
import { Http } from '@/server/httpClient';
import { app } from '@/server/laravel/container';
import { now } from '@/server/laravel/clock';
import { Activity } from '@/server/models/Activity';
import { Integration } from '@/server/models/Integration';
import { IntegrationServer } from '@/server/models/IntegrationServer';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { ActivityLine } from '@/server/support/Activity/ActivityLine';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, type TestResponse } from '@tests/harness';
import { deferredOnly } from './devnet.helpers';
import { FakeHetzner } from '@tests/Support/FakeHetzner';

type Row = Record<string, unknown>;

beforeEach(() => {
    // Sleep::fake()
    app.instance('sleep', { usleep: () => undefined });
});

async function hzAccount(workspace: Workspace, label = 'Hetzner Cloud'): Promise<Integration> {
    return workspace.integrations().create({
        provider: 'hetzner',
        label,
        credentials: { token: FakeHetzner.TOKEN },
        fingerprint: Integration.fingerprintOf('hetzner', { token: FakeHetzner.TOKEN + label }),
        meta: { servers: 0 },
        status: Integration.CONNECTED,
        last_checked_at: now(),
    });
}

async function hzConnect(workspace: Workspace, token: string = FakeHetzner.TOKEN, label: string | null = null, as: User | null = null): Promise<TestResponse> {
    return actingAs(as ?? (await ownerOf(workspace)))
        .from(workspace.url('/integrations'))
        .post(workspace.url('/integrations/connect/hetzner'), { label, credentials: { token } });
}

async function hzMember(workspace: Workspace, role: string): Promise<User> {
    const user = await UserFactory.new().create();
    await workspace.members().attach(user, { role });

    return user;
}

const ownerOf = async (workspace: Workspace): Promise<User> => (await workspace.related<User>('owner'))!;

async function hzIndexProps(workspace: Workspace, user: User | null = null): Promise<Row> {
    const response = (await actingAs(user ?? (await workspace.related<User>('owner'))!).get(workspace.url('/integrations'))).assertOk();

    return response.inertiaProps() as Row;
}

test('connecting Hetzner checks the token with Hetzner, keeps it encrypted and links machines by address', async () => {
    const hetzner = FakeHetzner.install().server(42, 'web-1', '198.51.100.7').server(43, 'spare', '198.51.100.8');
    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1', ip_address: '198.51.100.7' });

    (await hzConnect(workspace, undefined, 'Acme prod')).assertSessionHasNoErrors().assertRedirect();

    const integration = await Integration.query().sole();
    const owner = await ownerOf(workspace);
    expect(integration.label).toBe('Acme prod');
    expect(integration.credential('token')).toBe(FakeHetzner.TOKEN);
    expect(String((await db().selectFrom('integrations').select('credentials').executeTakeFirst())?.credentials)).not.toContain(FakeHetzner.TOKEN);
    expect(integration.meta).toEqual({ servers: 2 });
    expect(integration.status).toBe('connected');
    expect(integration.created_by).toBe(owner.id);
    expect(hetzner.called('GET')).toContain('GET servers');
    expect(await IntegrationServer.query().where('machine_id', machine.id).value('server_id')).toBe('42');
    expect(await IntegrationServer.query().count()).toBe(2);
    Http.assertSent((request) => request.hasHeader('Authorization', 'Bearer ' + FakeHetzner.TOKEN));

    const activity = await Activity.query().where('action', 'integration.connect').sole();
    expect(await ActivityLine.sentence(activity)).toBe(owner.name + ' connected Acme prod (Hetzner Cloud)');
    expect(JSON.stringify(activity.meta)).not.toContain(FakeHetzner.TOKEN);
});

test('a token Hetzner turns down is never saved, and the form says why', async () => {
    FakeHetzner.install();
    const workspace = await WorkspaceFactory.new().create();

    (await hzConnect(workspace, 'wrong-token-0123456789abcdef')).assertSessionHasErrors({ 'credentials.token': 'Hetzner Cloud turned these details down. Check they’re copied in full and still valid.' });
    (await hzConnect(workspace, '')).assertSessionHasErrors('credentials.token');

    expect(await Integration.query().count()).toBe(0);
    expect(await Activity.query().where('action', 'like', 'integration.%').count()).toBe(0);
});

test('the same project can’t be connected twice, but another one can', async () => {
    FakeHetzner.install();
    const workspace = await WorkspaceFactory.new().create();

    (await hzConnect(workspace)).assertSessionHasNoErrors();
    (await hzConnect(workspace)).assertSessionHasErrors({ 'credentials.token': 'This account is connected already, as Hetzner Cloud.' });

    expect(await Integration.query().count()).toBe(1);
});

test('credentials never reach the browser or the activity log', async () => {
    FakeHetzner.install().server(42, 'web-1', '198.51.100.7');
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    (await hzConnect(workspace)).assertSessionHasNoErrors();
    const integration = await Integration.query().sole();

    const index = (await actingAs(owner).get(workspace.url('/integrations'))).assertOk();
    const url = workspace.url('/integrations/' + integration.id);
    const show = (await actingAs(owner).get(url)).assertOk();
    const deferred = await deferredOnly(owner, url, show);

    for (const text of [index.getContent(), show.getContent(), JSON.stringify(deferred), JSON.stringify(await Activity.query().get()), JSON.stringify(integration)]) {
        expect(text).not.toContain(FakeHetzner.TOKEN);
    }
    expect(((deferred.servers as { list: Row[] }).list[0] as Row).name).toBe('web-1');
});

test('the Integrations page shows Hetzner as connectable, then as a real account with what it is doing', async () => {
    FakeHetzner.install().server(42, 'web-1', '198.51.100.7');
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    await MachineFactory.new().for(workspace).create({ name: 'web-1', ip_address: '198.51.100.7' });

    (await actingAs(owner).get(workspace.url('/integrations'))).assertInertia((page) =>
        page
            .where('providers.hetzner.name', 'Hetzner Cloud')
            .where('providers.hetzner.fields.0.key', 'token')
            .where('providers.hetzner.fields.0.secret', true)
            .where('providers.hetzner.fields.0.link', 'https://console.hetzner.com/projects')
            .has('providers.hetzner.capabilities', 7),
    );
    let hetzner = ((await hzIndexProps(workspace)).integrations as Row[]).find((row) => row.key === 'hetzner')!;
    expect(hetzner.action).toStrictEqual({ label: 'Connect', connect: 'hetzner' });
    expect(hetzner.connected).toBe(false);

    (await hzConnect(workspace, undefined, 'Acme prod')).assertSessionHasNoErrors();
    const integration = await Integration.query().sole();

    const props = await hzIndexProps(workspace);
    hetzner = (props.integrations as Row[]).find((row) => row.key === 'hetzner')!;
    expect(hetzner.connected).toBe(true);
    expect(hetzner.action).toStrictEqual({ label: 'Manage', connect: 'hetzner', accounts: [{ id: integration.id, label: 'Acme prod', href: '/integrations/' + integration.id }] });
    expect((props.connections as Row[])[0]).toMatchObject({ key: 'integration-' + integration.id, name: 'Acme prod', logo: 'hetzner', detail: '1 server', failing: false });

    (await actingAs(owner).get(workspace.url('/integrations/' + integration.id))).assertInertia((page) =>
        page
            .component('workspace/IntegrationShow')
            .where('integration.label', 'Acme prod')
            .where('integration.providerName', 'Hetzner Cloud')
            .where('usage.0', 'web-1 is linked to its server here.')
            .where('dependents.0', '1 machine loses resizing, restarts and snapshots from ServerOS.')
            .missing('servers'),
    );
});

test('a second project shows both accounts, and Manage lists them', async () => {
    FakeHetzner.install();
    const workspace = await WorkspaceFactory.new().create();
    const first = await hzAccount(workspace, 'Prod');
    const second = await hzAccount(workspace, 'Staging');

    const hetzner = ((await hzIndexProps(workspace)).integrations as Row[]).find((row) => row.key === 'hetzner')!;
    expect(hetzner.action).toStrictEqual({
        label: 'Manage',
        connect: 'hetzner',
        accounts: [
            { id: first.id, label: 'Prod', href: '/integrations/' + first.id },
            { id: second.id, label: 'Staging', href: '/integrations/' + second.id },
        ],
    });
});

test('only people who manage machines can connect, see or change an account', async () => {
    FakeHetzner.install();
    const workspace = await WorkspaceFactory.new().create();
    const integration = await hzAccount(workspace);
    const viewer = await hzMember(workspace, 'viewer');

    (await hzConnect(workspace, undefined, null, viewer)).assertForbidden();
    (await actingAs(viewer).get(workspace.url('/integrations/' + integration.id))).assertForbidden();
    (await actingAs(viewer).post(workspace.url('/integrations/' + integration.id + '/check'))).assertForbidden();
    (await actingAs(viewer).patch(workspace.url('/integrations/' + integration.id), { label: 'Mine' })).assertForbidden();
    (await actingAs(viewer).delete(workspace.url('/integrations/' + integration.id))).assertForbidden();

    const props = await hzIndexProps(workspace, viewer);
    expect((props.integrations as Row[]).find((row) => row.key === 'hetzner')!.action).toBeNull();
    expect(props.providers).toEqual([]);
    expect((props.connections as Row[])[0].target).toBeNull();

    const other = await WorkspaceFactory.new().create();
    (await actingAs(await ownerOf(other)).get(other.url('/integrations/' + integration.id))).assertNotFound();
    expect((await integration.fresh())!.label).toBe('Hetzner Cloud');
});

test('checking again marks a revoked token as failing, and a working one as connected again', async () => {
    const hetzner = FakeHetzner.install();
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    const integration = await hzAccount(workspace);
    const url = workspace.url('/integrations/' + integration.id + '/check');

    hetzner.failNext('GET', 'servers', 401, { error: { code: 'unauthorized', message: 'unable to authenticate' } });
    (await actingAs(owner).post(url)).assertRedirect();
    await integration.refresh();
    expect(integration.status).toBe('failing');
    expect(integration.last_error).toBe('Hetzner turned the token down. Check it’s copied in full and hasn’t been deleted.');
    expect(((await hzIndexProps(workspace)).connections as Row[]).find((row) => row.key === 'integration-' + integration.id)).toMatchObject({ failing: true, detail: 'Needs a new token' });

    (await actingAs(owner).post(url)).assertRedirect();
    expect((await integration.fresh())!.status).toBe('connected');
    expect((await integration.fresh())!.last_error).toBeNull();

    (await actingAs(owner).post(url)).assertRedirect();
    expect((await Activity.query().where('action', 'integration.check').pluck<Row>('meta')).map((m) => m.ok)).toEqual([false, true]);
});

test('renaming and disconnecting are recorded, and disconnecting a linked account needs its name typed', async () => {
    FakeHetzner.install();
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    const integration = await hzAccount(workspace);
    const machine = await MachineFactory.new().for(workspace).create();
    await integration.servers().create({ server_id: '42', name: 'web-1', machine_id: machine.id, details: [] });

    (await actingAs(owner).patch(workspace.url('/integrations/' + integration.id), { label: 'Acme prod' })).assertSessionHasNoErrors();
    expect((await integration.fresh())!.label).toBe('Acme prod');
    expect(await ActivityLine.sentence(await Activity.query().where('action', 'integration.rename').sole())).toBe(owner.name + ' renamed an account to Acme prod (was Hetzner Cloud)');

    (await actingAs(owner).delete(workspace.url('/integrations/' + integration.id))).assertSessionHasErrors('confirm');
    expect(await Integration.query().count()).toBe(1);

    (await actingAs(owner).delete(workspace.url('/integrations/' + integration.id), { confirm: 'Acme prod' })).assertRedirect(workspace.url('/integrations'));
    expect(await Integration.query().count()).toBe(0);
    expect(await IntegrationServer.query().count()).toBe(0);
    expect(await machine.fresh()).not.toBeNull();
    expect((await Activity.query().where('action', 'integration.disconnect').sole()).meta).toEqual({ provider: 'Hetzner Cloud', machines: 1 });
});

test('an account nothing depends on disconnects without typing its name', async () => {
    FakeHetzner.install();
    const workspace = await WorkspaceFactory.new().create();
    const integration = await hzAccount(workspace);

    (await actingAs(await ownerOf(workspace)).delete(workspace.url('/integrations/' + integration.id))).assertSessionHasNoErrors();
    expect(await Integration.query().count()).toBe(0);
});
