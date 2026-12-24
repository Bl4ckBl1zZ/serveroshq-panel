/** tests/Feature/MachinePolicyTest.php */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto, { randomBytes } from 'node:crypto';
import { beforeEach, expect, test } from 'vitest';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, mcpCall as harnessMcpCall, mcpKey, postJson, withToken, type AssertableInertia } from '@tests/harness';
import { daemonCsr } from '@tests/Support/Daemon';
import { Auth } from '@/server/auth';
import { Artisan } from '@/server/console/kernel';
import { Plan } from '@/server/enums/Plan';
import { Http } from '@/server/httpClient';
import { Factory as HttpFactory } from '@/server/httpClient/Factory';
import { now } from '@/server/laravel/clock';
import { Activity } from '@/server/models/Activity';
import { DaemonEnrolment } from '@/server/models/DaemonEnrolment';
import { DaemonRelease } from '@/server/models/DaemonRelease';
import { LogEntry } from '@/server/models/LogEntry';
import { Machine } from '@/server/models/Machine';
import { MachinePolicy } from '@/server/models/MachinePolicy';
import { McpToken, Scopes } from '@/server/models/McpToken';
import { StatusPage } from '@/server/models/StatusPage';
import { Tag } from '@/server/models/Tag';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { ActivityLine } from '@/server/support/Activity/ActivityLine';
import { DaemonUpdates } from '@/server/support/DaemonUpdates';
import { LogIngest } from '@/server/support/Logs/LogIngest';
import { MachinePolicies } from '@/server/support/Machines/MachinePolicies';

type Bag = Record<string, any>;

const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;

beforeEach(() => {
    config({ 'daemon.gateway_internal_url': 'http://127.0.0.1:8090', 'daemon.gateway_secret': 'test-gateway-secret' });
    Http.fake({ '127.0.0.1:8090/*': Http.response({ ok: true }) });
});

async function policyMachine(workspace: Workspace, name = 'web-1', version = 'v0.1.1-pre.24'): Promise<Machine> {
    const machine = await MachineFactory.new().for(workspace).create({ name });
    await machine
        .forceFill({ uid: crypto.randomUUID(), certificate_serial: randomBytes(6).toString('hex'), daemon_version: version, last_seen_at: now(), connected_at: now() })
        .save();

    return (await machine.fresh())!;
}

function policyControls(): Bag[] {
    return Http.recorded()
        .map(([r]) => r)
        .filter((r) => r.url().endsWith('/control') && ((r.data().control as Bag | undefined)?.type ?? null) === 'reconfigure')
        .map((r) => {
            const url = r.url();
            const start = url.indexOf('/machines/') + '/machines/'.length;
            return { uid: url.slice(start, url.indexOf('/control', start)), ...(r.data().control as Bag) };
        });
}

function policyUrl(workspace: Workspace, suffix = ''): string {
    return workspace.url() + '/settings/machine-policies' + suffix;
}

function policyForm(policy: MachinePolicy, changes: Bag = {}): Bag {
    return { name: policy.name, ...policy.settings(), ...changes };
}

async function hello(machine: Machine, version: string, extra: Bag): Promise<void> {
    (
        await postJson(
            '/api/gateway/hello',
            {
                serial: machine.certificate_serial,
                hello: { machine_id: machine.uid, daemon_version: version, supported_majors: [1], facts: { hostname: 'web-1' }, ...extra },
            },
            { 'X-Gateway-Secret': 'test-gateway-secret' },
        )
    ).assertOk();
}

/** mcpCall, its data read as loosely as the PHP test does. */
const mcpCall = async (...args: Parameters<typeof harnessMcpCall>) => (await harnessMcpCall(...args)) as Bag;
const same = (actual: unknown, expected: unknown) => expect(JSON.stringify(actual)).toBe(JSON.stringify(expected));

test('a machine follows its own policy, else the first policy its tags match, else the default', async () => {
    const workspace = await WorkspaceFactory.new()
        .onPlan(Plan.Pro)
        .create({ welcome: { segment: 'hosting' } });
    const machine = await policyMachine(workspace);

    const fallback = await MachinePolicies.defaultFor(workspace);
    expect(fallback.is_default).toBe(true);
    same(fallback.settings(), MachinePolicy.PRESETS.own);
    expect((await MachinePolicies.resolve(machine)).from).toBe('default');

    const tag = await Tag.query().forceCreate({ workspace_id: workspace.id, name: 'Game nodes', key: 'game nodes' });
    const quiet = await workspace.machinePolicies().create({ name: 'Quiet', discovery: false, applies_to: [{ field: 'tag', value: String(tag.id) }] });
    await machine.tags().attach(tag);
    const resolved = await MachinePolicies.resolve((await machine.fresh())!);
    expect(resolved.from).toBe('rule');
    expect(resolved.policy.id).toBe(quiet.id);
    expect(resolved.policy.getAttributes()).toStrictEqual((await quiet.fresh())!.getAttributes());

    const own = await workspace.machinePolicies().create({ name: 'Loud' });
    await machine.forceFill({ machine_policy_id: own.id }).save();
    expect((await MachinePolicies.for((await machine.fresh())!)).id).toBe(own.id);

    expect(await (await MachinePolicies.following(quiet)).count()).toBe(0);
    expect(await (await MachinePolicies.following(own)).pluck('id')).toStrictEqual([machine.id]);
});

test('a join command can carry a policy and tags, and the daemon gets the settings with its enrolment', async () => {
    config({ 'daemon.install_ready': true });
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const quiet = await workspace.machinePolicies().create({ name: 'Quiet', discovery: false, logs: false, updates: 'approve' });
    const london = await Tag.query().forceCreate({ workspace_id: workspace.id, name: 'London', key: 'london' });
    const dir = path.join(os.tmpdir(), 'serveros-ca-test-' + randomBytes(5).toString('hex'));
    config({ 'daemon.ca_cert': dir + '/ca.crt', 'daemon.ca_key': dir + '/ca.key' });
    await Artisan.call('daemon:ca', { action: 'init' });
    const owner = await ownerOf(workspace);

    const other = await (await WorkspaceFactory.new().create()).machinePolicies().create({ name: 'Theirs' });
    (await actingAs(owner).postJson(workspace.url() + '/machines/connect', { policy: other.id })).assertUnprocessable();

    try {
        const command = String(
            (await actingAs(owner).postJson(workspace.url() + '/machines/connect', { policy: quiet.id, tags: [london.id, 'env:prod'] })).assertOk().json('command'),
        );
        const token = /--token='([a-f0-9]{64})'/.exec(command)![1];
        const prod = await Tag.query().where('key', 'env:prod').sole();
        const enrolment = await DaemonEnrolment.query().sole();
        expect(enrolment.machine_policy_id).toBe(quiet.id);
        expect(enrolment.metadata).toStrictEqual({ tags: [london.id, prod.id] });

        Auth.forgetTestUser();
        const enrol = (
            await postJson('/api/daemon/enrol', {
                token,
                csr: daemonCsr(),
                daemon_version: 'v0.1.1-pre.24',
                protocol_majors: [1],
                facts: { hostname: 'lon-1', os: 'ubuntu', interfaces: [] },
            })
        ).assertCreated();

        same(enrol.json('settings'), { discovery: false, logs: false, log_ip_masking: 'off', security_watch: true, error_reports: true, updates_automatic: false, pinned_version: null });
        const machine = await Machine.query().where('uid', enrol.json('machine_id')).sole();
        expect(machine.machine_policy_id).toBe(quiet.id);
        expect((await machine.tags().get()).map((t: Tag) => t.name)).toStrictEqual(['env:prod', 'London']);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('on hello the policy wins: only what the daemon has differently is sent, and only what it reports', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const machine = await policyMachine(workspace);
    await (await MachinePolicies.defaultFor(workspace)).update({ logs: false, log_ip_masking: 'partial' });

    await hello(machine, 'v0.1.1-pre.24', { discovery: true, logs: true, log_ip_masking: 'hash', security_watch: true, updates_automatic: true });
    expect(policyControls()).toHaveLength(1);
    same(policyControls()[0], { uid: machine.uid, type: 'reconfigure', logs: false, log_ip_masking: 'partial' });
    expect((await machine.fresh())!.log_ip_masking).toBe('partial');

    await hello(machine, 'v0.1.1-pre.24', { discovery: true, logs: false, log_ip_masking: 'partial', security_watch: true, updates_automatic: true });
    expect(policyControls()).toHaveLength(1);

    await hello(machine, 'v0.1.1-pre.24', { log_ip_masking: 'off' });
    same(policyControls()[1], { uid: machine.uid, type: 'reconfigure', log_ip_masking: 'partial' });
});

test('logs off keeps nothing a daemon still sends', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const machine = await policyMachine(workspace);
    const line = { lines: [{ service: 'docker:a', name: 'shop', ts: now().getTimestampMs(), stream: 'stdout', line: 'hello' }] };

    expect(await LogIngest.store(machine, line)).toBe(1);
    await (await MachinePolicies.defaultFor(workspace)).update({ logs: false });
    expect(await LogIngest.store((await machine.fresh())!, line)).toBe(0);
    expect(await LogEntry.query().count()).toBe(1);
});

test('managers create, change, make default and delete policies; changes reach the machines that follow them', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const web = await policyMachine(workspace, 'web-1');
    const offline = await policyMachine(workspace, 'web-2');
    Http.swap(new HttpFactory());
    Http.fake({
        [`127.0.0.1:8090/machines/${offline.uid}/*`]: Http.response([], 404),
        '127.0.0.1:8090/*': Http.response({ ok: true }),
    });
    const owner = await ownerOf(workspace);

    (await actingAs(owner).get(policyUrl(workspace))).assertInertia((page: AssertableInertia) =>
        page.component('workspace/settings/MachinePolicies').has('policies', 1).where('policies.0.isDefault', true).where('policies.0.machines', 2),
    );

    const fallback = await MachinePolicies.defaultFor(workspace);
    (await actingAs(owner).put(policyUrl(workspace, '/' + fallback.id), policyForm(fallback, { discovery: false }))).assertSessionHasNoErrors();
    same(Object.fromEntries(policyControls().map((c) => [c.uid, c.discovery])), { [web.uid!]: false, [offline.uid!]: false });
    expect((await web.fresh())!.policy_pending).toBe(false);
    expect((await offline.fresh())!.policy_pending).toBe(true);
    expect(await ActivityLine.sentence(await Activity.query().where('action', 'machine_policy.update').sole())).toBe(owner.name + ' changed the machine policy Default 2 machines follow it');

    (await actingAs(owner).post(policyUrl(workspace), { ...policyForm(fallback), name: 'Default' })).assertSessionHasErrors('name');
    (await actingAs(owner).post(policyUrl(workspace), { ...policyForm(fallback), name: 'Hosting', logs: false })).assertSessionHasNoErrors();
    const hosting = await workspace.machinePolicies().where('name', 'Hosting').sole();

    const before = policyControls().length;
    (await actingAs(owner).post(policyUrl(workspace, '/' + hosting.id + '/default'))).assertSessionHasNoErrors();
    expect((await hosting.fresh())!.is_default).toBe(true);
    expect((await fallback.fresh())!.is_default).toBe(false);
    expect(policyControls().length - before).toBe(2);

    (await actingAs(owner).delete(policyUrl(workspace, '/' + hosting.id))).assertSessionHasErrors('policy');
    await web.forceFill({ machine_policy_id: fallback.id }).save();
    (await actingAs(owner).delete(policyUrl(workspace, '/' + fallback.id))).assertSessionHasNoErrors();
    expect((await web.fresh())!.machine_policy_id).toBeNull();
    expect((await MachinePolicies.for((await web.fresh())!)).id).toBe(hosting.id);

    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: 'viewer' });
    (await actingAs(viewer).get(policyUrl(workspace))).assertOk().assertInertia((page: AssertableInertia) => page.where('canManage', false));
    (await actingAs(viewer).put(policyUrl(workspace, '/' + hosting.id), policyForm(hosting, { logs: true }))).assertForbidden();
});

test('a tag rule’s policy reaches the tagged machines that didn’t pick their own', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const a = await policyMachine(workspace, 'node-a');
    const b = await policyMachine(workspace, 'node-b');
    const tag = await Tag.query().forceCreate({ workspace_id: workspace.id, name: 'Nodes', key: 'nodes' });
    await workspace.machinePolicies().create({ name: 'Quiet', logs: false, applies_to: [{ field: 'tag', value: String(tag.id) }] });
    const own = await workspace.machinePolicies().create({ name: 'Own' });
    await b.forceFill({ machine_policy_id: own.id }).save();
    const url = workspace.url() + '/tags';
    const owner = await ownerOf(workspace);

    (await actingAs(owner).post(url + '/assign', { type: 'machine', ids: [a.id, b.id], add: [tag.id] })).assertSessionHasNoErrors();
    expect(policyControls().map((c) => c.uid)).toStrictEqual([a.uid]);

    (await actingAs(owner).patch(url + '/' + tag.id, { name: 'Game nodes' })).assertSessionHasNoErrors();
    expect(policyControls()).toHaveLength(1);

    (await actingAs(owner).delete(url + '/' + tag.id)).assertSessionHasNoErrors();
    expect(policyControls()).toHaveLength(2);
    expect(policyControls()[1]).toMatchObject({ uid: a.uid, logs: true });
});

test('a machine can pick its policy, and approve a daemon update its policy holds back', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const machine = await policyMachine(workspace, 'web-1', 'v0.1.1-pre.23');
    await machine.forceFill({ facts: { hostname: 'web-1', arch: 'x86_64' } }).save();
    const careful = await workspace.machinePolicies().create({ name: 'Careful', updates: 'approve' });
    const base = workspace.url() + '/machines/' + machine.id;
    const owner = await ownerOf(workspace);

    (await actingAs(owner).put(base + '/policy', { policy: careful.id })).assertSessionHasNoErrors();
    expect(policyControls()[0]).toMatchObject({ uid: machine.uid, updates_automatic: false });
    expect(await ActivityLine.sentence(await Activity.query().where('action', 'machine.policy').sole())).toBe(owner.name + ' changed the policy of web-1 to Careful');

    await DaemonRelease.query().create({
        version: 'v0.1.1-pre.24',
        arch: 'amd64',
        channel: 'stable',
        sha256: 'a'.repeat(64),
        signature: Buffer.from('s'.repeat(64)).toString('base64'),
        notes_url: 'https://github.com/serveroshq/daemon/releases/tag/v0.1.1-pre.24',
    });
    (await actingAs(owner).get(base + '/settings')).assertInertia((page: AssertableInertia) =>
        page.where('policy.current.name', 'Careful').where('policy.from', 'machine').where('policy.supported', false).where('policy.daemon.available', 'v0.1.1-pre.24'),
    );

    expect((await DaemonUpdates.make().push()).offered).toStrictEqual([]);
    (await actingAs(owner).post(base + '/daemon-update')).assertSessionHasNoErrors();
    Http.assertSent((r) => ((r.data().control as Bag | undefined)?.type ?? null) === 'self_update' && (r.data().control as Bag).approved === true);

    (await actingAs(owner).put(base + '/policy', { policy: null })).assertSessionHasNoErrors();
    expect((await machine.fresh())!.machine_policy_id).toBeNull();
});

test('a new status page shows new services only when the policy says to', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const machine = await policyMachine(workspace);

    expect((await StatusPage.draftFor(machine)).include_new).toBe(false);
    await (await MachinePolicies.defaultFor(workspace)).update({ status_page_new: true });
    expect((await StatusPage.draftFor((await machine.fresh())!)).include_new).toBe(true);
});

test('with discovery off, a new machine is done once it connects', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    await (await MachinePolicies.defaultFor(workspace)).update({ discovery: false });
    const machine = await policyMachine(workspace);
    const enrolment = await DaemonEnrolment.query().create({
        workspace_id: workspace.id,
        machine_id: machine.id,
        token_hash: 'a'.repeat(64),
        expires_at: now().addMinutes(5),
        used_at: now(),
    });

    (await actingAs(await ownerOf(workspace)).getJson(workspace.url() + '/machines/connect/' + enrolment.id + '/status')).assertOk().assertJson({ state: 'discovered', discovery: false });
});

test('the welcome flow sets the default policy: a preset from what they run, then what they choose', async () => {
    const owner = await UserFactory.new().create();
    const workspace = await WorkspaceFactory.new()
        .for(owner, 'owner')
        .create({ onboarded_at: null, trial_ends_at: now().addDays(14) });
    const base = workspace.url() + '/welcome';

    (await actingAs(owner).post(base + '/about', { segment: 'hosting', servers: '20+', team: true })).assertSessionHasNoErrors();
    same((await MachinePolicies.defaultFor(workspace)).settings(), MachinePolicy.PRESETS.hosting);

    (await actingAs(owner).get(base)).assertInertia((page: AssertableInertia) => page.where('answers.control', null).where('presets.hosting.logs', false));

    const chosen = { ...MachinePolicy.PRESETS.hosting, logs: true, log_ip_masking: 'hash' };
    (await actingAs(owner).post(base + '/control', chosen)).assertSessionHasNoErrors();
    same((await MachinePolicies.defaultFor(workspace)).settings(), chosen);

    await actingAs(owner).post(base + '/about', { segment: 'own', servers: '1', team: false });
    expect((await MachinePolicies.defaultFor(workspace)).logs).toBe(true);
    expect((await MachinePolicies.defaultFor(workspace)).updates).toBe('approve');
    (await actingAs(owner).get(base)).assertInertia((page: AssertableInertia) => page.where('answers.control.log_ip_masking', 'hash'));
});

test('the API and AI apps can list, create and change policies, and connect or move machines with one', async () => {
    config({ 'daemon.install_ready': true });
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Business).create();
    const machine = await policyMachine(workspace);
    const london = await Tag.query().forceCreate({ workspace_id: workspace.id, name: 'London', key: 'london' });
    const key = await mcpKey(workspace);

    const created = await mcpCall(workspace, key, 'create_machine_policy', { name: 'Hosting', logs: false, updates: 'approve' });
    expect(created.error).toBe(false);
    expect(created.data.policy).toMatchObject({ name: 'Hosting', logs: false, discovery: true, updates: 'approve' });

    const added = await mcpCall(workspace, key, 'add_machine', { policy: 'hosting', tags: ['London'] });
    expect(added.error).toBe(false);
    expect(added.data.policy.name).toBe('Hosting');
    expect(added.data.tags).toStrictEqual(['London']);
    expect((await DaemonEnrolment.query().sole()).metadata).toStrictEqual({ tags: [london.id] });
    expect((await mcpCall(workspace, key, 'add_machine', { policy: 'Nope' })).error).toBe(true);

    const moved = await mcpCall(workspace, key, 'update_machine', { machine: machine.id, policy: 'Hosting' });
    expect(moved.data.changed.policy).toMatchObject({ from: 'Default', to: 'Hosting', sentToMachine: true });

    const changed = await mcpCall(workspace, key, 'update_machine_policy', { policy: 'Hosting', discovery: false });
    expect(changed.data.policy).toMatchObject({ discovery: false, machines: 1 });
    expect(policyControls().at(-1)).toMatchObject({ uid: machine.uid, discovery: false });

    const listed = await mcpCall(workspace, key, 'list_machine_policies');
    expect((listed.data.policies as Bag[]).map((p) => p.name)).toStrictEqual(['Default', 'Hosting']);

    const [, apiKey] = await McpToken.issueKey(workspace, await ownerOf(workspace), 'CI', [...Scopes.ALL], McpToken.API);
    (await withToken(apiKey).getJson('/api/v1/machine-policies')).assertOk().assertJsonPath('data.policies.1.name', 'Hosting');
});

test('error reports can be turned off by policy: a daemon that reports them on is told, an older one is not asked', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const machine = await policyMachine(workspace);
    await (await MachinePolicies.defaultFor(workspace)).update({ error_reports: false });

    await hello(machine, 'v0.1.1-pre.30', { discovery: true, logs: true, log_ip_masking: 'off', security_watch: true, error_reports: true, updates_automatic: true });
    expect(policyControls()).toHaveLength(1);
    same(policyControls()[0], { uid: machine.uid, type: 'reconfigure', error_reports: false });

    await hello(machine, 'v0.1.1-pre.30', { discovery: true, logs: true, log_ip_masking: 'off', security_watch: true, updates_automatic: true });
    expect(policyControls()).toHaveLength(1);

    expect((await MachinePolicies.defaultFor(workspace)).toDaemon()).toHaveProperty('error_reports', false);
    expect((await MachinePolicies.defaultFor(workspace)).toPageProps()).toHaveProperty('error_reports', false);
});

test('Docker clean-up is set on the policies page and through the API, and stays out of what machines are sent', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    await policyMachine(workspace);
    const owner = await ownerOf(workspace);
    const fallback = await MachinePolicies.defaultFor(workspace);
    const [, key] = await McpToken.issueKey(workspace, owner, 'CI', [...Scopes.ALL], McpToken.API);
    expect(fallback.docker_cleanup).toBe(true);

    (await actingAs(owner).put(policyUrl(workspace, `/${fallback.id}`), policyForm(fallback, { docker_cleanup: false }))).assertSessionHasNoErrors();
    const older = policyForm(fallback);
    delete older.docker_cleanup;
    (await actingAs(owner).put(policyUrl(workspace, `/${fallback.id}`), { ...older, name: 'Ours' })).assertSessionHasNoErrors();
    expect((await fallback.fresh())!.only(['name', 'docker_cleanup'])).toStrictEqual({ name: 'Ours', docker_cleanup: false });
    (await actingAs(owner).get(policyUrl(workspace))).assertInertia((page: AssertableInertia) => page.where('policies.0.docker_cleanup', false));

    const api = (method: string, path: string, body: Bag = {}) => withToken(key).json(method, `/api/v1/${path}`, body);
    (await api('PATCH', 'machine-policies/default', { dockerCleanup: true })).assertOk().assertJsonPath('data.policy.dockerCleanup', true).assertJsonPath('data.note', null);
    const id = (await api('POST', 'machine-policies', { name: 'Hosts', dockerCleanup: false })).assertOk().assertJsonPath('data.policy.dockerCleanup', false).json('data.policy.id');
    (await api('POST', 'machine-policies', { name: 'Web' })).assertOk().assertJsonPath('data.policy.dockerCleanup', true);
    (await api('PATCH', `machine-policies/${id}`, { name: 'Hosts 2' })).assertOk().assertJsonPath('data.policy.dockerCleanup', false);
    (await api('PATCH', `machine-policies/${id}`, { dockerCleanup: 'maybe' })).assertUnprocessable();
    const listed = (await api('GET', 'machine-policies')).assertOk().json('data.policies') as Bag[];
    expect(Object.fromEntries(listed.map((policy) => [policy.name, policy.dockerCleanup]))).toStrictEqual({ Ours: true, 'Hosts 2': false, Web: true });
    expect(policyControls()).toStrictEqual([]);
});
