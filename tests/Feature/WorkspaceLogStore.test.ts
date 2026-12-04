/** tests/Feature/WorkspaceLogStoreTest.php */
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { connectionDb } from '@/server/db/connections';
import { Plan } from '@/server/enums/Plan';
import { Activity } from '@/server/models/Activity';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { WorkspaceLogStore } from '@/server/models/WorkspaceLogStore';
import { LogStore } from '@/server/support/Logs/LogStore';
import { UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, ownLogStore } from '@tests/harness';

function logStorageUrl(workspace: Workspace, path = ''): string {
    return `${workspace.url()}/settings/log-storage${path}`;
}

function logStorageForm(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return { host: '93.184.215.10', port: 5432, database: 'logs', username: 'serveros', password: 'hunter2', prune: true, ...overrides };
}

const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;
const missingPath = () => `${tmpdir()}/no-such-dir-${Date.now().toString(16)}${Math.random().toString(16).slice(2)}/logs.sqlite`;

afterEach(async () => {
    await LogStore.flush();
});

test('only Scale workspaces can set it up', async () => {
    const pro = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const owner = await ownerOf(pro);

    (await actingAs(owner).get(logStorageUrl(pro)))
        .assertOk()
        .assertInertia((page) => page.component('workspace/settings/LogStorage').where('planAllows', false).where('store', null));
    (await actingAs(owner).put(logStorageUrl(pro), logStorageForm())).assertSessionHasErrors('host');
    (await actingAs(owner).post(logStorageUrl(pro, '/test'), logStorageForm())).assertSessionHasErrors('host');

    expect(await WorkspaceLogStore.query().count()).toBe(0);
});

test('saving keeps the connection, off, and the password never reaches the page', async () => {
    config({ 'serveros.egress_ip': '198.51.100.7' });
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Business).create();
    const owner = await ownerOf(workspace);

    (await actingAs(owner).put(logStorageUrl(workspace), logStorageForm({ prune: false }))).assertSessionHasNoErrors();

    const store = await WorkspaceLogStore.query().where('workspace_id', workspace.id).sole();
    expect(store.enabled).toBe(false);
    expect(store.driver).toBe('pgsql');
    expect(store.password).toBe('hunter2');
    expect(store.prune).toBe(false);

    (await actingAs(owner).put(logStorageUrl(workspace), logStorageForm({ password: '', database: 'other' }))).assertSessionHasNoErrors();
    expect((await store.fresh())!.password).toBe('hunter2');
    expect((await store.fresh())!.database).toBe('other');

    const page = await actingAs(owner).get(logStorageUrl(workspace));
    page.assertInertia((p) =>
        p.where('planAllows', true).where('egressIp', '198.51.100.7').where('store.hasPassword', true).where('store.database', 'other').missing('store.password'),
    );
    expect(page.getContent()).not.toContain('hunter2');
});

test('the form refuses bad details and private hosts', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Business).create();
    const owner = await ownerOf(workspace);

    (await actingAs(owner).put(logStorageUrl(workspace), logStorageForm({ port: 70000 }))).assertSessionHasErrors('port');
    (await actingAs(owner).put(logStorageUrl(workspace), logStorageForm({ password: '' }))).assertSessionHasErrors('password');
    (await actingAs(owner).put(logStorageUrl(workspace), logStorageForm({ host: 'db example com' }))).assertSessionHasErrors('host');
    for (const host of ['127.0.0.1', '10.0.0.5', '169.254.169.254', 'localhost']) {
        (await actingAs(owner).put(logStorageUrl(workspace), logStorageForm({ host }))).assertSessionHasErrors('host');
    }
    for (const database of ["x' host=10.0.0.5 dbname='postgres", 'logs;host=127.0.0.1', 'logs\nhost=127.0.0.1']) {
        (await actingAs(owner).put(logStorageUrl(workspace), logStorageForm({ database }))).assertSessionHasErrors('database');
    }

    expect(await WorkspaceLogStore.query().count()).toBe(0);
});

test('testing the saved connection says whether it works, without turning it on', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Business).create();
    const store = await ownLogStore(workspace, { enabled: false });
    const owner = await ownerOf(workspace);

    (await actingAs(owner).post(logStorageUrl(workspace, '/test'))).assertSessionHasNoErrors();
    expect((await store.fresh())!.enabled).toBe(false);
    expect((await store.fresh())!.last_ok_at).not.toBeNull();

    await store.forceFill({ database: missingPath() }).save();
    (await actingAs(owner).post(logStorageUrl(workspace, '/test'))).assertSessionHasErrors('connection');
    expect((await store.fresh())!.enabled).toBe(false);
    expect((await store.fresh())!.status).toBe('unreachable');
});

test('turning it on creates the tables and sends lines there', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Business).create();
    const path = join(mkdtempSync(join(tmpdir(), 'serveros-logstore-')), 'logs.sqlite');
    writeFileSync(path, '');
    const store = new WorkspaceLogStore();
    store.forceFill({
        workspace_id: workspace.id,
        driver: 'sqlite',
        host: 'db.example.com',
        port: 5432,
        database: path,
        username: 'serveros',
        password: 'secret',
        enabled: false,
    });
    await store.save();
    expect(await LogStore.isExternal(workspace)).toBe(false);

    (await actingAs(await ownerOf(workspace)).post(logStorageUrl(workspace, '/enable'))).assertSessionHasNoErrors();

    expect((await store.fresh())!.enabled).toBe(true);
    expect(await LogStore.connection(workspace)).toBe(`logs_ws_${workspace.id}`);
    const tables = (await connectionDb(await LogStore.connection(workspace)).introspection.getTables()).map((t) => t.name);
    expect(tables).toContain('log_entries');
    expect(tables).toContain('log_counts');
    expect(await Activity.query().where('workspace_id', workspace.id).where('action', 'workspace.log_storage_enable').exists()).toBe(true);
});

test('a store that fails its test is not turned on', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Business).create();
    const store = await ownLogStore(workspace, { enabled: false });
    await store.forceFill({ database: missingPath() }).save();

    (await actingAs(await ownerOf(workspace)).post(logStorageUrl(workspace, '/enable'))).assertSessionHasErrors('connection');

    expect((await store.fresh())!.enabled).toBe(false);
    expect(await LogStore.isExternal(workspace)).toBe(false);
});

test('turning it off sends new lines back to ours, and only then can it be removed', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Business).create();
    const store = await ownLogStore(workspace);
    expect(await LogStore.isExternal(workspace)).toBe(true);
    const owner = await ownerOf(workspace);

    (await actingAs(owner).delete(logStorageUrl(workspace))).assertSessionHasErrors('connection');
    expect(await store.fresh()).not.toBeNull();

    (await actingAs(owner).post(logStorageUrl(workspace, '/disable'))).assertSessionHasNoErrors();
    expect((await store.fresh())!.enabled).toBe(false);
    expect(await LogStore.isExternal(workspace)).toBe(false);

    (await actingAs(owner).delete(logStorageUrl(workspace))).assertSessionHasNoErrors();
    expect(await store.fresh()).toBeNull();
    const actions = await Activity.query().where('workspace_id', workspace.id).pluck('action');
    expect(actions).toContain('workspace.log_storage_disable');
    expect(actions).toContain('workspace.log_storage_remove');
});

test('saving and changing it is recorded', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Business).create();
    const owner = await ownerOf(workspace);

    await actingAs(owner).put(logStorageUrl(workspace), logStorageForm());
    await actingAs(owner).put(logStorageUrl(workspace), logStorageForm({ password: '', prune: false }));
    await actingAs(owner).put(logStorageUrl(workspace), logStorageForm({ password: '', prune: false }));

    const entries = await Activity.query().where('workspace_id', workspace.id).where('action', 'workspace.log_storage_update').oldest('id').get();
    expect(entries).toHaveLength(2);
    expect(entries[0].meta).toMatchObject({ added: true });
    expect(entries[1].meta).toEqual({ prune: false });
});

test('changing where an enabled store points tests it first', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Business).create();
    const store = await ownLogStore(workspace);

    (await actingAs(await ownerOf(workspace)).put(logStorageUrl(workspace), logStorageForm({ host: '93.184.215.99' }))).assertSessionHasErrors('connection');

    expect((await store.fresh())!.host).toBe('db.example.com');
});

test('the saved password is never sent to a different server or user', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Business).create();
    const store = await ownLogStore(workspace, { host: '93.184.215.10', enabled: false });
    const message = 'Enter the password again when you change the host, port or user.';
    const owner = await ownerOf(workspace);

    for (const change of [{ host: '93.184.215.66' }, { port: 6543 }, { username: 'postgres' }]) {
        (await actingAs(owner).post(logStorageUrl(workspace, '/test'), logStorageForm({ password: '', ...change }))).assertSessionHasErrors({ password: message });
        (await actingAs(owner).put(logStorageUrl(workspace), logStorageForm({ password: '', ...change }))).assertSessionHasErrors({ password: message });
    }
    expect((await store.fresh())!.host).toBe('93.184.215.10');
    expect((await store.fresh())!.password).toBe('secret');

    (await actingAs(owner).put(logStorageUrl(workspace), logStorageForm({ host: '93.184.215.66', password: 'new-one' }))).assertSessionHasNoErrors();
    expect((await store.fresh())!.host).toBe('93.184.215.66');
    expect((await store.fresh())!.password).toBe('new-one');
});

test('members who can’t change settings can’t manage it', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Business).create();
    const store = await ownLogStore(workspace);
    const member = await UserFactory.new().create();
    await workspace.members().attach(member.id, { role: 'member' });

    (await actingAs(member).get(logStorageUrl(workspace))).assertInertia((page) => page.where('canManage', false));
    (await actingAs(member).put(logStorageUrl(workspace), logStorageForm())).assertForbidden();
    (await actingAs(member).post(logStorageUrl(workspace, '/test'))).assertForbidden();
    (await actingAs(member).post(logStorageUrl(workspace, '/disable'))).assertForbidden();
    (await actingAs(member).delete(logStorageUrl(workspace))).assertForbidden();

    expect((await store.fresh())!.enabled).toBe(true);
});
