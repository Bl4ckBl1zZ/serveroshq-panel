/** tests/Feature/MachineMetadataTest.php */
import crypto, { randomBytes } from 'node:crypto';
import { beforeEach, expect, test } from 'vitest';
import { MachineFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, mcpCall as harnessMcpCall, mcpKey, postJson, type AssertableInertia } from '@tests/harness';
import { Plan } from '@/server/enums/Plan';
import { Http } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { Activity } from '@/server/models/Activity';
import { DaemonEnrolment } from '@/server/models/DaemonEnrolment';
import { DaemonRelease } from '@/server/models/DaemonRelease';
import type { Machine } from '@/server/models/Machine';
import { Tag } from '@/server/models/Tag';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Notification } from '@/server/notifications';
import { MonitorAlert } from '@/server/notifications/MonitorAlert';
import { ActivityLine } from '@/server/support/Activity/ActivityLine';
import { DaemonUpdates } from '@/server/support/DaemonUpdates';
import { MachinePolicies } from '@/server/support/Machines/MachinePolicies';

type Bag = Record<string, any>;

const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;
/** mcpCall, its data read as loosely as the PHP test does. */
const mcpCall = async (...args: Parameters<typeof harnessMcpCall>) => (await harnessMcpCall(...args)) as Bag;
const same = (actual: unknown, expected: unknown) => expect(JSON.stringify(actual)).toBe(JSON.stringify(expected));

beforeEach(() => {
    config({ 'daemon.gateway_internal_url': 'http://127.0.0.1:8090', 'daemon.gateway_secret': 'test-gateway-secret' });
    Http.fake({ '127.0.0.1:8090/*': Http.response({ ok: true }) });
});

async function detailsMachine(workspace: Workspace, name = 'node-1', facts: Bag = {}): Promise<Machine> {
    const machine = await MachineFactory.new().for(workspace).create({ name, provider: 'Other' });
    await machine
        .forceFill({
            uid: crypto.randomUUID(),
            certificate_serial: randomBytes(6).toString('hex'),
            daemon_version: 'v0.1.1-pre.24',
            last_seen_at: now(),
            connected_at: now(),
            facts: { hostname: name, arch: 'x86_64', ...facts },
        })
        .save();

    return (await machine.fresh())!;
}

async function detailsHello(machine: Machine, hello: Bag = {}): Promise<void> {
    (
        await postJson(
            '/api/gateway/hello',
            {
                serial: machine.certificate_serial,
                hello: { machine_id: machine.uid, daemon_version: 'v0.1.1-pre.24', supported_majors: [1], facts: { hostname: machine.name, arch: 'x86_64' }, ...hello },
            },
            { 'X-Gateway-Secret': 'test-gateway-secret' },
        )
    ).assertOk();
}

function detailsControls(type = 'reconfigure'): Bag[] {
    return Http.recorded()
        .map(([r]) => r)
        .filter((r) => r.url().endsWith('/control') && ((r.data().control as Bag | undefined)?.type ?? null) === type)
        .map((r) => {
            const url = r.url();
            const start = url.indexOf('/machines/') + '/machines/'.length;
            return { uid: url.slice(start, url.indexOf('/control', start)), ...(r.data().control as Bag) };
        });
}

const tagNames = async (machine: Machine) => (await (await machine.fresh())!.tags().get()).map((t: Tag) => t.name);

async function release(version: string, notesUrl: string | null = null): Promise<DaemonRelease> {
    return DaemonRelease.query().create({
        version,
        arch: 'amd64',
        channel: 'stable',
        sha256: 'a'.repeat(64),
        signature: Buffer.from('s'.repeat(64)).toString('base64'),
        ...(notesUrl === null ? {} : { notes_url: notesUrl }),
    });
}

test('a provider or region set by hand stays; emptied, detection fills it in again', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const machine = await detailsMachine(workspace);
    const url = workspace.url() + '/machines/' + machine.id;
    const hetzner = { hostname: 'node-1', arch: 'x86_64', hosting: { provider: 'Hetzner', region: 'eu-central', source: 'instance_metadata' } };
    const owner = await ownerOf(workspace);

    await detailsHello(machine, { facts: hetzner });
    expect((await machine.fresh())!.provider).toBe('Hetzner');
    expect((await machine.fresh())!.region).toBe('eu-central');

    (
        await actingAs(owner).patch(url, {
            name: 'node-1',
            environment: 'production',
            provider: 'OVH',
            region: 'lon1',
            tier: 'performance',
            tags: ['customer:acme', 'rack:b2'],
        })
    ).assertSessionHasNoErrors();
    await detailsHello(machine, { facts: hetzner });
    const changed = (await machine.fresh())!;
    expect(changed.provider).toBe('OVH');
    expect(changed.provider_manual).toBe(true);
    expect(changed.region).toBe('lon1');
    expect(changed.tier).toBe('performance');
    expect(await tagNames(machine)).toStrictEqual(['customer:acme', 'rack:b2']);
    expect(await ActivityLine.sentence(await Activity.query().where('action', 'machine.metadata').sole())).toContain('changed the details of node-1');

    (await actingAs(owner).patch(url, { name: 'node-1', environment: 'production', provider: '', region: '', tier: '', tags: [] })).assertSessionHasNoErrors();
    const emptied = (await machine.fresh())!;
    expect(emptied.provider).toBe('Hetzner');
    expect(emptied.provider_manual).toBe(false);
    expect(emptied.region).toBe('eu-central');
    expect(emptied.tier).toBeNull();
    expect(await emptied.tagIds()).toStrictEqual([]);

    (await actingAs(owner).patch(url, { name: 'node-1', environment: 'production', tags: ['a,b'] })).assertSessionHasErrors('tags');
});

test('details can be set on many machines at once', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const a = await detailsMachine(workspace, 'a');
    const b = await detailsMachine(workspace, 'b');
    const other = await detailsMachine(await WorkspaceFactory.new().create(), 'theirs');
    const url = workspace.url() + '/machines/metadata';
    const owner = await ownerOf(workspace);

    (await actingAs(owner).post(url, { machines: [a.id, other.id], tier: 'budget' })).assertSessionHasErrors('machines.1');

    (await actingAs(owner).post(url, { machines: [a.id, b.id], region: 'lon1', tier: 'budget' })).assertSessionHasNoErrors();

    expect((await a.fresh())!.region).toBe('lon1');
    expect((await a.fresh())!.tier).toBe('budget');
    expect((await b.fresh())!.region).toBe('lon1');
    expect((await b.fresh())!.tier).toBe('budget');
    expect((await b.fresh())!.provider).toBe('Other');
    expect((await Activity.query().where('action', 'machines.metadata').sole()).meta).toMatchObject({ machines: 2 });
});

test('a policy can apply by machine details or a tag, and the first in order wins', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Business).create();
    const fast = await detailsMachine(workspace, 'fast');
    const cheap = await detailsMachine(workspace, 'cheap');
    const url = workspace.url();
    const fallback = await MachinePolicies.defaultFor(workspace);
    const acme = await Tag.query().forceCreate({ workspace_id: workspace.id, name: 'customer:acme', key: 'customer:acme' });
    const owner = await ownerOf(workspace);

    (
        await actingAs(owner).post(url + '/settings/machine-policies', {
            name: 'Performance',
            ...fallback.settings(),
            logs: false,
            applies_to: [
                { field: 'tier', value: 'performance' },
                { field: 'nonsense', value: 'x' },
            ],
        })
    ).assertSessionHasErrors('applies_to.1.field');
    (
        await actingAs(owner).post(url + '/settings/machine-policies', {
            name: 'Performance',
            ...fallback.settings(),
            logs: false,
            applies_to: [
                { field: 'tier', value: 'performance' },
                { field: 'tag', value: 'Customer:Acme' },
            ],
        })
    ).assertSessionHasNoErrors();
    const performance = await workspace.machinePolicies().where('name', 'Performance').sole();
    same(performance.applies_to, [
        { field: 'tier', value: 'performance' },
        { field: 'tag', value: String(acme.id) },
    ]);
    expect(detailsControls()).toStrictEqual([]);

    (await actingAs(owner).post(url + '/machines/metadata', { machines: [fast.id], tier: 'Performance' })).assertSessionHasNoErrors();
    expect((await MachinePolicies.resolve((await fast.fresh())!)).from).toBe('rule');
    expect((await MachinePolicies.for((await fast.fresh())!)).id).toBe(performance.id);
    expect(detailsControls()).toHaveLength(1);
    expect(detailsControls()[0]).toMatchObject({ uid: fast.uid, logs: false });

    await cheap.tags().attach(acme);
    expect((await MachinePolicies.for((await cheap.fresh())!)).id).toBe(performance.id);

    const racks = await Tag.query().forceCreate({ workspace_id: workspace.id, name: 'Racks', key: 'racks' });
    const loud = await workspace.machinePolicies().create({ name: 'Loud', applies_to: [{ field: 'tag', value: String(racks.id) }], position: 10 });
    await fast.tags().attach(racks);
    expect((await MachinePolicies.for((await fast.fresh())!)).id).toBe(performance.id);
    (await actingAs(owner).post(url + '/settings/machine-policies/order', { policies: [loud.id] })).assertSessionHasNoErrors();
    expect((await MachinePolicies.for((await fast.fresh())!)).id).toBe(loud.id);

    (await actingAs(owner).get(url + '/settings/machine-policies')).assertOk();
    const listed = await mcpCall(workspace, await mcpKey(workspace), 'list_machine_policies');
    expect((listed.data.policies as Bag[]).find((p) => p.name === 'Performance')!.appliesTo).toHaveLength(2);
});

test('provisioning scripts tag a machine as it connects, and find machines by their details', async () => {
    config({ 'daemon.install_ready': true });
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Business).create();
    const key = await mcpKey(workspace);

    const added = await mcpCall(workspace, key, 'add_machine', { region: 'lon1', tier: 'budget', labels: { customer: 'acme' } });
    expect(added.error).toBe(false);
    same((await DaemonEnrolment.query().sole()).metadata, { region: 'lon1', tier: 'budget', tags: [(await Tag.query().where('key', 'customer:acme').sole()).id] });
    expect((await mcpCall(workspace, key, 'add_machine', { labels: { 'bad,key': 'x' } })).error).toBe(true);

    const machine = await detailsMachine(workspace, 'tagged');
    await mcpCall(workspace, key, 'update_machine', { machine: machine.id, tier: 'performance', labels: { customer: 'acme', rack: 'b2' } });
    await detailsMachine(workspace, 'plain');
    expect(await tagNames(machine)).toStrictEqual(['customer:acme', 'rack:b2']);

    const names = async (args: Bag) => ((await mcpCall(workspace, key, 'list_machines', args)).data.machines as Bag[]).map((m) => m.name);
    expect(await names({ tier: 'PERFORMANCE' })).toStrictEqual(['tagged']);
    expect(await names({ label: 'rack' })).toStrictEqual(['tagged']);
    expect(await names({ label: 'customer=nope' })).toStrictEqual([]);
});

test('a pinned policy keeps machines on one release, and a pin set elsewhere is put back', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const machine = await detailsMachine(workspace);
    for (const version of ['v0.1.1-pre.23', 'v0.1.1-pre.25']) await release(version);
    const policy = await MachinePolicies.defaultFor(workspace);
    const url = workspace.url() + '/settings/machine-policies/' + policy.id;
    const owner = await ownerOf(workspace);

    (await actingAs(owner).put(url, { name: 'Default', ...policy.settings(), updates: 'pinned', pinned_version: null })).assertSessionHasErrors('pinned_version');
    (await actingAs(owner).put(url, { name: 'Default', ...policy.settings(), updates: 'pinned', pinned_version: 'v9.9.9' })).assertSessionHasErrors('pinned_version');
    (await actingAs(owner).put(url, { name: 'Default', ...policy.settings(), updates: 'pinned', pinned_version: 'v0.1.1-pre.23' })).assertSessionHasNoErrors();
    expect(detailsControls()[0]).toMatchObject({ updates_automatic: false, pinned_version: 'v0.1.1-pre.23' });

    expect((await DaemonUpdates.available((await machine.fresh())!))?.version).toBe('v0.1.1-pre.23');
    expect(await DaemonUpdates.make().push()).toMatchObject({ offered: [], waiting: [] });

    await detailsHello(machine, { pinned_version: null, updates_automatic: false });
    same(detailsControls().at(-1), { uid: machine.uid, type: 'reconfigure', pinned_version: 'v0.1.1-pre.23' });
    const before = detailsControls().length;
    await detailsHello(machine, { pinned_version: 'v0.1.1-pre.23', updates_automatic: false });
    expect(detailsControls()).toHaveLength(before);
});

test('machines that ask first get one workspace update notice and individual update activity', async () => {
    Notification.fake();
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    await (await MachinePolicies.defaultFor(workspace)).update({ updates: 'approve' });
    const one = await detailsMachine(workspace, 'one');
    const two = await detailsMachine(workspace, 'two');
    const made = await release('v0.1.1-pre.25', 'https://github.com/serveroshq/daemon/releases/tag/v0.1.1-pre.25');
    const owner = await ownerOf(workspace);

    const result = await DaemonUpdates.make().push();
    expect(result.offered).toStrictEqual([]);
    expect(result.waiting).toStrictEqual(['one', 'two']);
    expect(detailsControls('self_update')).toStrictEqual([]);
    Notification.assertSentTimes(MonitorAlert, 1);
    Notification.assertSentTo(owner, MonitorAlert, (n: MonitorAlert) => n.subject === 'Daemon v0.1.1-pre.25 is ready to install');
    expect(await ActivityLine.sentence(await Activity.query().where('action', 'daemon.update_waiting').sole())).toBe('v0.1.1-pre.25 is waiting for approval on 2 machines');

    (await actingAs(owner).post(workspace.url() + '/settings/machine-policies/' + (await MachinePolicies.defaultFor(workspace)).id + '/install-updates')).assertSessionHasNoErrors();
    expect(
        detailsControls('self_update')
            .map((c) => c.uid)
            .sort(),
    ).toStrictEqual([one.uid, two.uid].sort());
    expect(detailsControls('self_update').every((c) => c.approved === true)).toBe(true);

    (await actingAs(owner).get(workspace.url() + '/machines/' + two.id + '/settings')).assertInertia((page: AssertableInertia) =>
        page.where('policy.daemon.compareUrl', 'https://github.com/serveroshq/daemon/compare/v0.1.1-pre.24...v0.1.1-pre.25'),
    );

    await detailsHello(one, { daemon_version: 'v0.1.1-pre.25' });
    await detailsHello(two, { daemon_version: 'v0.1.1-pre.25' });
    expect(await ActivityLine.sentence(await Activity.query().where('action', 'machine.daemon_updated').where('machine_id', one.id).sole())).toBe(
        'one is on a new daemon v0.1.1-pre.24 to v0.1.1-pre.25',
    );
    expect(await Activity.query().where('action', 'machine.daemon_updated').count()).toBe(2);

    await detailsHello(one, { daemon_version: 'v0.1.1-pre.25' });
    Notification.assertSentTimes(MonitorAlert, 1);
    expect(await Activity.query().where('action', 'machine.daemon_updated').count()).toBe(2);
    expect(made.version).toBe('v0.1.1-pre.25');
});
