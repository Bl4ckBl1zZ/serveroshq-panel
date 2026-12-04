/** tests/Feature/MachineSshAccessTest.php */
import crypto from 'node:crypto';
import { expect, test } from 'vitest';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { artisan } from '@/server/console/kernel';
import { actingAs, config, get, post, withHeaders, type AssertableInertia } from '@tests/harness';
import { Http } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import type { Machine } from '@/server/models/Machine';
import { Activity } from '@/server/models/Activity';
import { DaemonJob } from '@/server/models/DaemonJob';
import { MachineSshAccess } from '@/server/models/MachineSshAccess';
import { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Notification } from '@/server/notifications';
import { SshAccessNotice } from '@/server/notifications/SshAccessNotice';
import { SshAccess } from '@/server/support/Machines/SshAccess';

const SAM_KEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOa5UVLh9q5PqF8muKTP2DGKLJrZn2qznkNYi2utyZPM sam@laptop';
const MAYA_KEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAID3ubrWIidC40h+ZxYSYIaudOGNpgpQmmMymSHis6Jzp maya@laptop';
const MAYA_PRINT = 'SHA256:/0yqGWgTMB6OHeRdsuaadhD9R0nY0bhZ6qo/LJkfJXU';
const LEO_KEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAII0f60yGQh4H30UzqGNBIiq2z8VO+u8wAM/MJTfft7fj';
const LEO_PRINT = 'SHA256:wiUx8hYNQIJ18u9ja8Vh90t7D6aQRssj+8/5ZCXrNMI';

async function sshMachine(online = true): Promise<[Workspace, Machine, string, User, User]> {
    config({ 'daemon.commands_enabled': true, 'daemon.gateway_internal_url': 'http://127.0.0.1:8090', 'daemon.gateway_secret': 'test-gateway-secret' });
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202) });
    Notification.fake();

    const workspace = await WorkspaceFactory.new().create({ name: 'Acme' });
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1', ip_address: '203.0.113.20' });
    await machine
        .forceFill({
            uid: crypto.randomUUID(),
            last_seen_at: online ? now() : now().subHours(1),
            facts: {
                hostname: 'web-1',
                security: {
                    ssh: { ports: [22], permit_root_login: 'prohibit-password', password_authentication: false, kbd_interactive_authentication: false, use_pam: true, source: 'sshd -T' },
                    logins: { window_secs: 86400, failed: 132, sources: 41, root: 98, accepted_password: 0 },
                },
            },
        })
        .save();

    const member = await UserFactory.new().create({ name: 'Maya Patel', email: 'maya@acme.dev' });
    await workspace.members().attach(member.id, { role: 'member' });
    const admin = await UserFactory.new().create({ name: 'Ada Admin', email: 'ada@acme.dev' });
    await workspace.members().attach(admin.id, { role: 'admin' });

    return [workspace, machine, workspace.url() + `/machines/${machine.id}`, member, admin];
}

type Bag = Record<string, any>;
const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;

function sshJobsSent(): Bag[] {
    return Http.recorded()
        .map(([r]) => r)
        .filter((r) => r.url().endsWith('/commands'))
        .map((r) => (r.data().command as Bag).job as Bag);
}

async function sshJobUpdate(machine: Machine, jobId: string, state: string, error: Bag | null = null): Promise<void> {
    const payload = Object.fromEntries(Object.entries({ job_id: jobId, state, error, result: state === 'succeeded' ? { keys: 2 } : null }).filter(([, v]) => v !== null));
    (await withHeaders({ 'X-Gateway-Secret': 'test-gateway-secret' }).postJson('/api/gateway/machines/' + machine.uid + '/ingest', { envelopes: [{ v: 1, kind: 'job_update', payload }] })).assertOk();
}

const sameJobs = (expected: Bag[]) => expect(JSON.stringify(sshJobsSent())).toBe(JSON.stringify(expected));
const fresh = async (access: MachineSshAccess) => (await access.fresh())!;

async function sshRow(machine: Machine, user: User | null, key: string, columns: Record<string, unknown> = {}): Promise<MachineSshAccess> {
    const parsed = SshAccess.parseKey(key);
    const row = new MachineSshAccess();
    await row
        .forceFill({
            workspace_id: machine.workspace_id,
            machine_id: machine.id,
            user_id: user?.id ?? null,
            email: user?.email ?? 'jordan@northstudio.dev',
            name: user?.name ?? 'Jordan Lee',
            external: user === null,
            login: 'serveros',
            public_key: key,
            key_type: parsed?.type ?? null,
            fingerprint: parsed?.fingerprint ?? null,
            key_comment: parsed?.comment ?? null,
            state: MachineSshAccess.ACTIVE,
            ...columns,
        })
        .save();

    return row;
}

test('a public key’s fingerprint is the one ssh-keygen shows, and anything else is refused', () => {
    expect(SshAccess.parseKey(MAYA_KEY)).toMatchObject({ type: 'ssh-ed25519', comment: 'maya@laptop', fingerprint: MAYA_PRINT });
    expect(SshAccess.parseKey(LEO_KEY)).toMatchObject({ comment: null, fingerprint: LEO_PRINT });
    expect(SshAccess.parseKey('ssh-ed25519 notbase64!!')).toBeNull();
    expect(SshAccess.parseKey('ssh-dss AAAAB3NzaC1kc3MAAACBAP')).toBeNull();
    expect(SshAccess.parseKey('ssh-rsa AAAAC3NzaC1lZDI1NTE5AAAAID3ubrWIidC40h+ZxYSYIaudOGNpgpQmmMymSHis6Jzp')).toBeNull();
    expect(SshAccess.parseKey('-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAA')).toBeNull();
});

test('the Access tab lists the keys ServerOS added, the machine’s SSH settings and failed sign-ins', async () => {
    const [workspace, machine, url, member] = await sshMachine();
    const owner = await workspace.related<User>('owner');
    await sshRow(machine, member, MAYA_KEY, { added_at: now().subHours(1) });
    await sshRow(machine, null, SAM_KEY, { expires_at: now().addDays(30) });
    await sshRow(machine, owner, LEO_KEY, { state: MachineSshAccess.REMOVED });

    (await actingAs(owner).get(`${url}/access`)).assertOk().assertInertia((page) =>
        page
            .component('workspace/MachineShow')
            .where('access.canApprove', true)
            .where('access.login', 'serveros')
            .where('access.address', '203.0.113.20')
            .where('access.ssh.passwords', false)
            .where('access.ssh.rootLogin', 'prohibit-password')
            .where('access.ssh.ports', [22])
            .where('access.signIns.failed', 132)
            .where('access.signIns.root', 98)
            .where('access.signIns.hours', 24)
            .has('access.people', 2)
            .where('access.people.0.name', 'Maya Patel')
            .where('access.people.0.role', 'Member')
            .where('access.people.0.fingerprint', MAYA_PRINT)
            .where('access.people.0.keyType', 'ED25519')
            .where('access.people.1.external', true)
            .where('access.people.1.email', 'jordan@northstudio.dev')
            .has('access.members', 3)
            .etc(),
    );

    (await actingAs(member).get(`${url}/access`)).assertOk().assertInertia((page) =>
        page.where('access.canApprove', false).where('access.members', []).where('access.people.0.mine', true).etc(),
    );
});

test('an owner gives a member access with their key: the add job goes out and the member hears about it', async () => {
    const [workspace, , url, member] = await sshMachine();
    const owner = await ownerOf(workspace);

    (await actingAs(owner).post(`${url}/access`, { people: [{ userId: member.id, key: MAYA_KEY }], login: 'serveros' })).assertRedirect();

    const access = await MachineSshAccess.query().sole();
    expect(access.state).toBe(MachineSshAccess.ADDING);
    expect(access.user_id).toBe(member.id);
    expect(access.fingerprint).toBe(MAYA_PRINT);
    expect(access.decided_by_id).toBe(owner.id);
    expect(access.expires_at).toBeNull();
    sameJobs([{ type: 'ssh_key', user: 'serveros', action: 'add', public_key: MAYA_KEY }]);
    expect((await DaemonJob.query().find(access.job_id))!.kind).toBe('ssh_key');
    expect((await Activity.query().where('action', 'machine.ssh_access.give').sole()).meta).toMatchObject({ access_id: access.id, login: 'serveros', fingerprint: MAYA_PRINT });
    Notification.assertSentTo(member, SshAccessNotice, (n: SshAccessNotice) => n.kind === 'given');
});

test('a member given access without a key adds their own, and only then does the machine change', async () => {
    const [workspace, , url, member] = await sshMachine();

    (await actingAs(await ownerOf(workspace)).post(`${url}/access`, { people: [{ userId: member.id }], login: 'serveros' })).assertRedirect();
    const access = await MachineSshAccess.query().sole();
    expect(access.state).toBe(MachineSshAccess.WAITING_KEY);
    expect(sshJobsSent()).toStrictEqual([]);
    Notification.assertSentTo(member, SshAccessNotice, (n: SshAccessNotice) => n.kind === 'waiting_key');

    (await actingAs(member).post(`${url}/access/request`, { key: MAYA_KEY })).assertRedirect().assertSessionHasNoErrors();

    expect((await fresh(access)).state).toBe(MachineSshAccess.ADDING);
    expect((await fresh(access)).fingerprint).toBe(MAYA_PRINT);
    expect(await MachineSshAccess.query().count()).toBe(1);
    expect(sshJobsSent()).toHaveLength(1);
    expect(await Activity.query().where('action', 'machine.ssh_access.key').exists()).toBe(true);
});

test('someone outside the workspace needs a key pasted for them and an end date, and gets no account or email', async () => {
    const [workspace, , url] = await sshMachine();
    actingAs(await ownerOf(workspace));

    (await post(`${url}/access`, { people: [{ email: 'priya@contractor.io' }], login: 'serveros', expiresInDays: 30 })).assertSessionHasErrors('people.0.key');
    (await post(`${url}/access`, { people: [{ email: 'priya@contractor.io', key: SAM_KEY }], login: 'serveros' })).assertSessionHasErrors('expiresInDays');
    (await post(`${url}/access`, { people: [{ email: 'priya@contractor.io', key: SAM_KEY }], login: 'serveros', expiresInDays: 45 })).assertSessionHasErrors('expiresInDays');

    (await post(`${url}/access`, { people: [{ email: 'Priya@Contractor.io', key: SAM_KEY }], login: 'serveros', expiresInDays: 30 })).assertRedirect().assertSessionHasNoErrors();

    const access = await MachineSshAccess.query().sole();
    expect(access.external).toBe(true);
    expect(access.user_id).toBeNull();
    expect(access.email).toBe('priya@contractor.io');
    expect(access.expires_at!.toDateString()).toBe(now().addDays(30).toDateString());
    expect(await User.query().where('email', 'priya@contractor.io').exists()).toBe(false);
    Notification.assertNothingSent();
});

test('a key that isn’t a public key, or already has access, is refused, and so is any login but serveros', async () => {
    const [workspace, machine, url, member] = await sshMachine();
    await sshRow(machine, member, MAYA_KEY);
    const owner = await ownerOf(workspace);
    actingAs(owner);

    (await post(`${url}/access`, { people: [{ userId: owner.id, key: 'not a key' }], login: 'serveros' })).assertSessionHasErrors('people.0.key');
    (await post(`${url}/access`, { people: [{ userId: owner.id, key: MAYA_KEY }], login: 'serveros' })).assertSessionHasErrors('people.0.key');
    (await post(`${url}/access`, { people: [{ userId: owner.id, key: SAM_KEY }], login: 'root' })).assertSessionHasErrors('login');
    (await post(`${url}/access`, { people: [{ userId: (await UserFactory.new().create()).id, key: SAM_KEY }], login: 'serveros' })).assertSessionHasErrors('people.0.userId');

    expect(await MachineSshAccess.query().count()).toBe(1);
    expect(sshJobsSent()).toStrictEqual([]);
});

test('only people who manage members give, approve or turn down access', async () => {
    const [, machine, url, member, admin] = await sshMachine();
    const request = await sshRow(machine, admin, SAM_KEY, { state: MachineSshAccess.REQUESTED, requested_at: now() });

    (await actingAs(member).post(`${url}/access`, { people: [{ userId: member.id, key: MAYA_KEY }], login: 'serveros' })).assertForbidden();
    (await actingAs(member).post(`${url}/access/${request.id}/approve`)).assertForbidden();
    (await actingAs(member).post(`${url}/access/${request.id}/decline`)).assertForbidden();
    (await actingAs(member).delete(`${url}/access`)).assertForbidden();
    (await actingAs(member).get(`${url}/access/${request.id}`)).assertForbidden();

    (await actingAs(admin).post(`${url}/access/${request.id}/approve`)).assertRedirect();
    expect((await fresh(request)).state).toBe(MachineSshAccess.ADDING);
});

test('a member asks, the owners and admins are told, and approving sends the key', async () => {
    const [workspace, , url, member, admin] = await sshMachine();
    const owner = await ownerOf(workspace);

    (await actingAs(member).post(`${url}/access/request`, { key: MAYA_KEY, note: 'Checking the queue' })).assertRedirect().assertSessionHasNoErrors();

    const access = await MachineSshAccess.query().sole();
    expect(access.state).toBe(MachineSshAccess.REQUESTED);
    expect(access.note).toBe('Checking the queue');
    expect(sshJobsSent()).toStrictEqual([]);
    expect((await Activity.query().where('action', 'machine.ssh_access.request').sole()).user_id).toBe(member.id);
    Notification.assertSentTo([owner, admin], SshAccessNotice, (n: SshAccessNotice) => n.kind === 'requested');
    Notification.assertNotSentTo(member, SshAccessNotice);

    (await actingAs(member).post(`${url}/access/request`, { key: SAM_KEY })).assertSessionHasErrors('key');

    (await actingAs(owner).get(`${url}/access/${access.id}`)).assertOk().assertInertia((page: AssertableInertia) =>
        page
            .component('workspace/SshAccessApproval')
            .where('canDecide', true)
            .where('access.fingerprint', MAYA_PRINT)
            .where('access.name', 'Maya Patel')
            .where('access.note', 'Checking the queue')
            .where('machine.name', 'web-1'),
    );
    (await actingAs(member).get(`${url}/access/${access.id}`)).assertOk().assertInertia((page: AssertableInertia) => page.where('canDecide', false).where('access.mine', true));

    (await actingAs(owner).post(`${url}/access/${access.id}/approve`)).assertRedirect();

    expect((await fresh(access)).state).toBe(MachineSshAccess.ADDING);
    expect((await fresh(access)).decided_by_id).toBe(owner.id);
    sameJobs([{ type: 'ssh_key', user: 'serveros', action: 'add', public_key: MAYA_KEY }]);
    expect(await Activity.query().where('action', 'machine.ssh_access.approve').exists()).toBe(true);
    Notification.assertSentTo(member, SshAccessNotice, (n: SshAccessNotice) => n.kind === 'approved');

    (await actingAs(owner).post(`${url}/access/${access.id}/approve`)).assertSessionHasErrors('access');
});

test('turning a request down changes nothing on the machine and tells the person', async () => {
    const [workspace, machine, url, member] = await sshMachine();
    const access = await sshRow(machine, member, MAYA_KEY, { state: MachineSshAccess.REQUESTED, requested_at: now() });

    (await actingAs(await ownerOf(workspace)).post(`${url}/access/${access.id}/decline`)).assertRedirect();

    expect((await fresh(access)).state).toBe(MachineSshAccess.DECLINED);
    expect(sshJobsSent()).toStrictEqual([]);
    expect(await Activity.query().where('action', 'machine.ssh_access.decline').exists()).toBe(true);
    Notification.assertSentTo(member, SshAccessNotice, (n: SshAccessNotice) => n.kind === 'declined');
});

test('someone who can approve adds their own key straight away', async () => {
    const [workspace, , url] = await sshMachine();

    (await actingAs(await ownerOf(workspace)).post(`${url}/access/request`, { key: SAM_KEY })).assertRedirect().assertSessionHasNoErrors();

    expect((await MachineSshAccess.query().sole()).state).toBe(MachineSshAccess.ADDING);
    expect(sshJobsSent()).toHaveLength(1);
    Notification.assertNothingSent();
});

test('an offline machine can’t take a key, so nothing is added and the reason comes back', async () => {
    const [workspace, machine, url, member] = await sshMachine(false);
    const request = await sshRow(machine, member, MAYA_KEY, { state: MachineSshAccess.REQUESTED, requested_at: now() });
    const owner = await ownerOf(workspace);
    actingAs(owner);

    (await post(`${url}/access`, { people: [{ userId: owner.id, key: SAM_KEY }], login: 'serveros' })).assertSessionHasErrors('access');
    (await post(`${url}/access/${request.id}/approve`)).assertSessionHasErrors('access');

    expect(await MachineSshAccess.query().count()).toBe(1);
    expect((await fresh(request)).state).toBe(MachineSshAccess.REQUESTED);
    expect(sshJobsSent()).toStrictEqual([]);
});

test('the machine’s answer makes the key active, or says why it couldn’t be added', async () => {
    const [workspace, machine, url, member] = await sshMachine();
    const owner = await ownerOf(workspace);
    await actingAs(owner).post(`${url}/access`, { people: [{ userId: member.id, key: MAYA_KEY }, { userId: owner.id, key: SAM_KEY }], login: 'serveros' });
    const [maya, sam] = await MachineSshAccess.query().orderBy('id').get();

    await sshJobUpdate(machine, maya.job_id!, 'running');
    expect((await fresh(maya)).state).toBe(MachineSshAccess.ADDING);
    await sshJobUpdate(machine, maya.job_id!, 'succeeded');
    await sshJobUpdate(machine, sam.job_id!, 'failed', { phase: 'ssh', message: 'user serveros does not exist' });

    expect((await fresh(maya)).state).toBe(MachineSshAccess.ACTIVE);
    expect((await fresh(maya)).added_at).not.toBeNull();
    expect((await fresh(sam)).state).toBe(MachineSshAccess.FAILED);
    expect((await fresh(sam)).error).toContain('sudo useradd -m -s /bin/bash serveros');
    expect(((await Activity.query().where('action', 'machine.ssh_access.failed').sole()).meta as Bag).access_id).toBe(sam.id);

    (await post(`${url}/access/${sam.id}/retry`)).assertRedirect();
    expect((await fresh(sam)).state).toBe(MachineSshAccess.ADDING);
    expect(sshJobsSent()).toHaveLength(3);
});

test('removing someone sends the remove job, and the key is gone once the machine says so', async () => {
    const [workspace, machine, url, member] = await sshMachine();
    const access = await sshRow(machine, member, MAYA_KEY);
    const owner = await ownerOf(workspace);

    (await actingAs(owner).delete(`${url}/access/${access.id}`)).assertRedirect();

    expect((await fresh(access)).state).toBe(MachineSshAccess.REMOVING);
    expect((await fresh(access)).removed_by_id).toBe(owner.id);
    sameJobs([{ type: 'ssh_key', user: 'serveros', action: 'remove', public_key: MAYA_KEY }]);
    expect(await Activity.query().where('action', 'machine.ssh_access.revoke').exists()).toBe(true);

    await sshJobUpdate(machine, (await fresh(access)).job_id!, 'succeeded');
    expect((await fresh(access)).state).toBe(MachineSshAccess.REMOVED);
    expect((await fresh(access)).removed_at).not.toBeNull();

    (await get(`${url}/access`)).assertInertia((page: AssertableInertia) => page.has('access.people', 0).etc());
});

test('a removal the machine refuses leaves the key listed with why', async () => {
    const [workspace, machine, url, member] = await sshMachine();
    const access = await sshRow(machine, member, MAYA_KEY);
    await actingAs(await ownerOf(workspace)).delete(`${url}/access/${access.id}`);

    await sshJobUpdate(machine, (await fresh(access)).job_id!, 'refused', { phase: 'policy', message: 'machine is in read-only mode' });

    expect((await fresh(access)).state).toBe(MachineSshAccess.ACTIVE);
    expect((await fresh(access)).error).toContain('read-only mode');
});

test('people can withdraw their own request or remove their own key, but not someone else’s', async () => {
    const [, machine, url, member, admin] = await sshMachine();
    const mine = await sshRow(machine, member, MAYA_KEY, { state: MachineSshAccess.REQUESTED, requested_at: now() });
    const theirs = await sshRow(machine, admin, SAM_KEY);

    (await actingAs(member).delete(`${url}/access/${theirs.id}`)).assertForbidden();
    (await actingAs(member).delete(`${url}/access/${mine.id}`)).assertRedirect();

    expect((await fresh(mine)).state).toBe(MachineSshAccess.REMOVED);
    expect(sshJobsSent()).toStrictEqual([]);
    expect(await Activity.query().where('action', 'machine.ssh_access.withdraw').exists()).toBe(true);
});

test('remove everyone takes off every key ServerOS added and drops waiting requests', async () => {
    const [workspace, machine, url, member, admin] = await sshMachine();
    const active = await sshRow(machine, member, MAYA_KEY);
    const waiting = await sshRow(machine, admin, SAM_KEY, { state: MachineSshAccess.REQUESTED });

    (await actingAs(await ownerOf(workspace)).delete(`${url}/access`)).assertRedirect();

    expect((await fresh(active)).state).toBe(MachineSshAccess.REMOVING);
    expect((await fresh(waiting)).state).toBe(MachineSshAccess.REMOVED);
    expect(sshJobsSent()).toHaveLength(1);
    expect(((await Activity.query().where('action', 'machine.ssh_access.revoke_all').sole()).meta as Bag).count).toBe(2);
});

test('access ends on its date and when someone leaves the workspace', async () => {
    const [workspace, machine, , member, admin] = await sshMachine();
    const expired = await sshRow(machine, null, SAM_KEY, { expires_at: now().subMinute() });
    const later = await sshRow(machine, null, LEO_KEY, { expires_at: now().addDay() });
    const askedTooLate = await sshRow(machine, admin, LEO_KEY, { state: MachineSshAccess.REQUESTED, login: 'serveros', expires_at: now().subMinute() });
    const leaver = await sshRow(machine, member, MAYA_KEY);
    await workspace.members().detach(member.id);

    await artisan('ssh-access:end').assertSuccessful();

    expect((await fresh(expired)).state).toBe(MachineSshAccess.REMOVING);
    expect((await fresh(later)).state).toBe(MachineSshAccess.ACTIVE);
    expect((await fresh(askedTooLate)).state).toBe(MachineSshAccess.REMOVED);
    expect((await fresh(leaver)).state).toBe(MachineSshAccess.REMOVING);
    expect(sshJobsSent().map((j) => j.public_key)).toStrictEqual([SAM_KEY, MAYA_KEY]);
    expect([...new Set(sshJobsSent().map((j) => j.action))]).toStrictEqual(['remove']);
    expect(
        (await Activity.query().where('action', 'machine.ssh_access.end').get())
            .map((a) => (a.meta as Bag).reason as string)
            .sort(),
    ).toStrictEqual(['expired', 'expired', 'left']);

    await artisan('ssh-access:end').assertSuccessful();
    expect(sshJobsSent()).toHaveLength(2);
});

test('expired keys on an offline machine wait for it to come back', async () => {
    const [, machine] = await sshMachine(false);
    const expired = await sshRow(machine, null, SAM_KEY, { expires_at: now().subMinute() });

    await artisan('ssh-access:end').assertSuccessful();

    expect((await fresh(expired)).state).toBe(MachineSshAccess.ACTIVE);
    expect((await fresh(expired)).error).toContain('offline');
    expect(await Activity.query().where('action', 'machine.ssh_access.end').exists()).toBe(false);
});

test('a machine that never answers stops being waited on', async () => {
    const [, machine, , member] = await sshMachine();
    const job = await DaemonJob.query().create({ id: crypto.randomUUID(), machine_id: machine.id, kind: 'ssh_key', command: [], state: 'queued', log: [] });
    const access = await sshRow(machine, member, MAYA_KEY, { state: MachineSshAccess.ADDING, job_id: job.id });
    await DaemonJob.query().whereKey(job.id).update({ updated_at: now().subMinutes(20) });
    await MachineSshAccess.query().whereKey(access.id).update({ updated_at: now().subMinutes(20) });

    await artisan('ssh-access:end').assertSuccessful();

    expect((await fresh(access)).state).toBe(MachineSshAccess.FAILED);
    expect((await fresh(access)).error).toContain('didn’t answer');
});

test('another workspace’s access can’t be seen or changed', async () => {
    const [workspace, , url] = await sshMachine();
    const other = await WorkspaceFactory.new().create();
    const otherMachine = await MachineFactory.new().for(other).create();
    const foreign = await sshRow(otherMachine, null, SAM_KEY, { state: MachineSshAccess.REQUESTED });
    const owner = await ownerOf(workspace);

    (await actingAs(owner).get(`${url}/access/${foreign.id}`)).assertNotFound();
    (await actingAs(owner).post(`${url}/access/${foreign.id}/approve`)).assertNotFound();
    (await actingAs(owner).delete(`${url}/access/${foreign.id}`)).assertNotFound();
    expect((await fresh(foreign)).state).toBe(MachineSshAccess.REQUESTED);
});
