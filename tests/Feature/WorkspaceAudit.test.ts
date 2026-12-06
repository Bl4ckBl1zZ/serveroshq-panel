/** tests/Feature/WorkspaceAuditTest.php */
import { expect, test } from 'vitest';
import { MachineFactory, UserFactory, WorkspaceFactory, WorkspaceInvitationFactory } from '@tests/factories';
import { actingAs, assertAuthenticatedAs, del, deleteJson, get, patch, post, postJson, put, route, testSession, UploadedFile, viewAsUrl } from '@tests/harness';
import { Activity } from '@/server/models/Activity';
import { AdminAction } from '@/server/models/AdminAction';
import { BackupDestination } from '@/server/models/BackupDestination';
import { McpToken } from '@/server/models/McpToken';
import { ServiceGroup } from '@/server/models/ServiceGroup';
import { Tag } from '@/server/models/Tag';
import type { User } from '@/server/models/User';
import { Workspace } from '@/server/models/Workspace';
import { Storage } from '@/server/storage';
import { ActivityLine } from '@/server/support/Activity/ActivityLine';

type Bag = Record<string, unknown>;

function auditHost(workspace: Workspace): string {
    return workspace.url();
}

async function activitySentences(workspace: Workspace): Promise<string[]> {
    const entries = await Activity.query().where('workspace_id', workspace.id).orderBy('id').get();
    const out: string[] = [];
    for (const entry of entries) out.push(await ActivityLine.sentence(entry));
    return out;
}

const owner = async (workspace: Workspace): Promise<User> => (await workspace.owner())!;

async function viewAsOwner(workspace: Workspace): Promise<User> {
    const boss = await UserFactory.new().admin().create({ name: 'Boss' });
    await actingAs(boss).post(viewAsUrl(await owner(workspace)), { reason: 'Helping out' });

    return boss;
}

test('renaming the workspace, its logo, and deleting it are recorded', async () => {
    Storage.fake('public');
    const workspace = await WorkspaceFactory.new().create({ name: 'Acme' });
    const sam = await owner(workspace);
    await sam.forceFill({ name: 'Sam' }).save();

    (await actingAs(sam).patch(auditHost(workspace) + '/settings/general', { name: 'Acme' })).assertRedirect();
    (await actingAs(sam).patch(auditHost(workspace) + '/settings/general', { name: 'Acme Ltd' })).assertRedirect();
    (await actingAs(sam).call('POST', auditHost(workspace) + '/settings/logo', {}, {}, { logo: UploadedFile.fake().image('logo.png') })).assertRedirect();
    (await actingAs(sam).delete(auditHost(workspace) + '/settings/logo')).assertRedirect();
    (await actingAs(sam).delete(auditHost(workspace) + '/settings/logo')).assertRedirect();

    expect(await activitySentences(workspace)).toEqual(['Sam renamed the workspace to Acme Ltd (was Acme)', 'Sam changed the workspace logo', 'Sam removed the workspace logo']);
});

test('a workspace deleted while viewing as its owner stays in the admin log', async () => {
    const workspace = await WorkspaceFactory.new().create({ name: 'Acme', slug: 'acme' });
    await viewAsOwner(workspace);

    await del(auditHost(workspace) + '/settings/workspace', { confirmation: 'acme' });

    expect(await Workspace.query().find(workspace.id)).toBeNull();
    expect(await Activity.query().count()).toBe(0);
    const staff = await AdminAction.query().where('action', 'viewas.write').sole();
    expect((staff.meta as Bag).action).toBe('workspace.delete');
    expect(staff.target_label).toBe('Acme');
});

test('tags and service groups say who made, changed and removed them', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const sam = await owner(workspace);
    await sam.forceFill({ name: 'Sam' }).save();
    const [a, b] = (await MachineFactory.new().count(2).for(workspace).create()) as unknown as import('@/server/models/Machine').Machine[];
    await a.forceFill({ name: 'web-1' }).save();

    await actingAs(sam).post(auditHost(workspace) + '/tags', { name: 'Web' });
    const tag = await Tag.query().sole();
    await actingAs(sam).post(auditHost(workspace) + '/tags/assign', { type: 'machine', ids: [a.id, b.id], add: [tag.id] });
    await actingAs(sam).post(auditHost(workspace) + '/tags/assign', { type: 'machine', ids: [a.id, b.id], add: [tag.id] });
    await actingAs(sam).patch(auditHost(workspace) + `/tags/${tag.id}`, { name: 'Web' });
    await actingAs(sam).patch(auditHost(workspace) + `/tags/${tag.id}`, { name: 'Frontend' });
    await actingAs(sam).delete(auditHost(workspace) + `/tags/${tag.id}`);

    // From the machine's page (machine set), the entry names the machine; from the Services page it doesn't.
    const services = auditHost(workspace) + '/service-groups';
    const aaa = [ServiceGroup.serviceRef(a.id, 'docker:aaa')];
    await actingAs(sam).post(services, { name: 'Data', services: aaa, machine: a.id });
    const data = await ServiceGroup.query().sole();
    await actingAs(sam).put(`${services}/${data.id}`, { name: 'Data', services: aaa, machine: a.id });
    await actingAs(sam).put(`${services}/${data.id}`, { name: 'Databases', services: aaa });
    await actingAs(sam).delete(`${services}/${data.id}`);

    expect(await activitySentences(workspace)).toEqual([
        'Sam created the tag Web',
        'Sam changed the tags of 2 machines',
        'Sam renamed a tag to Frontend (was Web)',
        'Sam deleted the tag Frontend',
        'Sam created the service group Data on web-1',
        'Sam renamed a service group to Databases (was Data)',
        'Sam deleted the service group Databases',
    ]);
});

test('accepting an invitation says who joined, and as what', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const invitee = await UserFactory.new().create({ name: 'Priya', email: 'priya@example.com' });
    await WorkspaceInvitationFactory.new().for(workspace).withToken('join-token').create({ email: 'priya@example.com', role: 'admin' });

    await actingAs(invitee).post(route('invitations.accept', { token: 'join-token' }));

    const entry = await Activity.query().where('action', 'member.join').sole();
    expect(entry.user_id).toBe(invitee.id);
    expect(await ActivityLine.sentence(entry)).toBe('Priya joined the workspace as Admin');
});

test('editing a backup destination is recorded only when something changed', async () => {
    await editingABackupDestination();
});

export async function editingABackupDestination(): Promise<void> {
    const workspace = await WorkspaceFactory.new().create();
    await (await owner(workspace)).forceFill({ name: 'Sam' }).save();
    const machine = await MachineFactory.new().for(workspace).create();
    const destination = new BackupDestination().fill({ name: 'Vault', type: 'machine', machine_id: machine.id });
    destination.workspace_id = workspace.id;
    await destination.save();

    const url = auditHost(workspace) + `/backup-destinations/${destination.id}`;
    (await actingAs(await owner(workspace)).put(url, { name: 'Vault' })).assertRedirect();
    (await actingAs(await owner(workspace)).put(url, { name: 'Big vault' })).assertRedirect();

    expect(await activitySentences(workspace)).toEqual(['Sam changed the backup destination Big vault (was Vault)']);
}

test('what staff change while viewing as someone that records nothing itself is still noted, for us only', async () => {
    const workspace = await WorkspaceFactory.new().create();
    await viewAsOwner(workspace);

    (await put(auditHost(workspace) + '/settings/notifications', { alert_emails: 'none', weekly_summary: false })).assertRedirect();

    expect(await Activity.query().count()).toBe(0);
    const staff = await AdminAction.query().where('action', 'viewas.write').sole();
    expect(staff.meta).toMatchObject({ action: 'workspace.settings.notifications', what: 'changed Settings › Notifications', staff_only: true });
    expect(staff.target_id).toBe(workspace.id);
    expect(staff.impersonation_session_id).not.toBeNull();
});

test('a write that records itself is not noted twice, and a refused one not at all', async () => {
    const workspace = await WorkspaceFactory.new().create({ name: 'Acme' });
    await viewAsOwner(workspace);

    (await patch(auditHost(workspace) + '/settings/general', { name: 'Acme Ltd' })).assertRedirect();
    (await patch(auditHost(workspace) + '/settings/general', { name: '' })).assertSessionHasErrors('name');

    expect((await AdminAction.query().where('action', 'viewas.write').pluck<Bag>('meta')).map((m) => (typeof m === 'string' ? JSON.parse(m) : m).action)).toEqual(['workspace.rename']);
});

test('MCP keys and the MCP terms are off limits while viewing as someone', async () => {
    const workspace = await WorkspaceFactory.new().create();
    await viewAsOwner(workspace);

    (await postJson(auditHost(workspace) + '/settings/mcp/keys', { name: 'Laptop' })).assertForbidden();
    (await postJson('/settings/mcp-terms')).assertForbidden();
    (await post('/oauth/authorize', { approve: '1' })).assertForbidden();
    expect(await McpToken.query().count()).toBe(0);
    expect((await (await owner(workspace)).fresh())!.mcp_terms_accepted_at).toBeNull();
});

test('an API key, or a hand-off to their own domain, is off limits while viewing as someone', async () => {
    const workspace = await WorkspaceFactory.new().create();
    await viewAsOwner(workspace);

    (await postJson(auditHost(workspace) + '/settings/api/keys', { name: 'Deploy bot' }))
        .assertForbidden()
        .assertJsonPath('message', 'You’re viewing as this person, so keys and apps that act as them are off limits.');
    (await get(auditHost(workspace) + '/domains/go?to=/machines')).assertForbidden();
    expect(await McpToken.query().count()).toBe(0);
});

test('a Google or GitHub connect the admin started for themselves never lands on the person', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const boss = await UserFactory.new().admin().create({ name: 'Boss' });

    await actingAs(boss)
        .withSession({ 'oauth.connect': { provider: 'github', return: '/settings/profile' } })
        .post(viewAsUrl(await owner(workspace)), { reason: 'Helping out' });

    await assertAuthenticatedAs(await owner(workspace));
    expect(testSession().has('oauth.connect')).toBe(false);
    (await get('/auth/github/callback?code=abc&state=xyz')).assertForbidden();
    expect(await (await owner(workspace)).socialAccounts().count()).toBe(0);
});

test('the workspace’s GitHub connection is off limits while viewing as someone', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const installation = await workspace.githubInstallations().create({ installation_id: 1, account_login: 'acme', connected_by: workspace.owner_id });
    await viewAsOwner(workspace);

    (await get(auditHost(workspace) + '/settings/github/connect')).assertForbidden();
    (await get('/github/setup?installation_id=2&setup_action=install')).assertForbidden();
    (await deleteJson(auditHost(workspace) + '/settings/github/' + installation.id))
        .assertForbidden()
        .assertJsonPath('message', 'You’re viewing as this person, so their GitHub connection is off limits.');
    expect(await workspace.githubInstallations().count()).toBe(1);
});

test('what staff add or remove while viewing as someone reads as added or removed', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const other = await WorkspaceFactory.new().for(await owner(workspace), 'owner').create();
    await viewAsOwner(workspace);

    (await post(auditHost(workspace) + `/pins/${other.slug}`)).assertRedirect();
    (await del(auditHost(workspace) + `/pins/${other.slug}`)).assertRedirect();

    expect((await AdminAction.query().where('action', 'viewas.write').pluck<Bag>('meta')).map((m) => (typeof m === 'string' ? JSON.parse(m) : m).what)).toEqual([
        'added Pins',
        'removed Pins',
    ]);
});

test('creating a workspace is the first line of its activity', async () => {
    const sam = await UserFactory.new().create({ name: 'Sam' });
    await WorkspaceFactory.new().for(sam, 'owner').create();

    (await actingAs(sam).post('/workspaces', { name: 'Client B' })).assertRedirect();

    const workspace = await Workspace.query().where('name', 'Client B').sole();
    expect(await activitySentences(workspace)).toEqual(['Sam created the workspace Client B']);
    const entry = await Activity.query().where('workspace_id', workspace.id).sole();
    expect(entry.user_id).toBe(sam.id);
    expect(entry.ip).toBe('127.0.0.1');
});
