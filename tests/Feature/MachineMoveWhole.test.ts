/** tests/Feature/MachineMoveWholeTest.php */
import fs from 'node:fs';
import { beforeEach, expect, test } from 'vitest';
import { Plan } from '@/server/enums/Plan';
import { Event } from '@/server/events';
import { MachinesSwapped } from '@/server/events/MachinesSwapped';
import { Http, type ClientRequest } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { app } from '@/server/laravel/container';
import { basePath, langPath } from '@/server/laravel/paths';
import { Str } from '@/server/laravel/str';
import { Activity } from '@/server/models/Activity';
import { DaemonJob } from '@/server/models/DaemonJob';
import { Integration } from '@/server/models/Integration';
import { IntegrationDnsRecord } from '@/server/models/IntegrationDnsRecord';
import { IntegrationServer } from '@/server/models/IntegrationServer';
import { Machine } from '@/server/models/Machine';
import { MachineMove } from '@/server/models/MachineMove';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { ActivityLine } from '@/server/support/Activity/ActivityLine';
import { ReceiverKey } from '@/server/support/Backups/ReceiverKey';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { CloudflareDns } from '@/server/support/Integrations/Cloudflare/CloudflareDns';
import { MachineMoves } from '@/server/support/Machines/MachineMoves';
import { MachineFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, pestTest, postJson, travel, withHeaders, type TestResponse } from '@tests/harness';
import { FakeCloudflare } from '@tests/Support/FakeCloudflare';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Bag = Record<string, any>;
type Setup = [workspace: Workspace, from: Machine, to: Machine, url: string];
type Ready = [workspace: Workspace, from: Machine, to: Machine, url: string, move: MachineMove];
type Before = (workspace: Workspace, from: Machine, to: Machine) => unknown;

const WHOLE_PUBLIC_KEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIwholewholewholewholewholewholewholewhole serveros-backups';

const WHOLE_HOST_KEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIdestinationhostkeydestinationhostkey';

const GB = 1024 ** 3;
const SECRET = { 'X-Gateway-Secret': 'test-gateway-secret' };
const ownerOf = async (workspace: Workspace): Promise<User> => (await workspace.related<User>('owner'))!;
const bag = (response: TestResponse): Bag => response.json() as Bag;
const jobIn = (job: DaemonJob): Bag => (job.command as Bag).job;
const timeoutOf = (job: DaemonJob): number => (job.command as Bag).timeout_secs;
const tick = (): Promise<void> => MachineMoves.make().tick(now());
const onlyMove = async (): Promise<MachineMove> => (await MachineMove.query().sole()) as MachineMove;

/** As the workspace's owner. */
async function send(workspace: Workspace, url: string, body: Bag = {}): Promise<TestResponse> {
    return actingAs(await ownerOf(workspace)).postJson(url, body);
}

async function read(workspace: Workspace, url: string): Promise<Bag> {
    return bag((await actingAs(await ownerOf(workspace)).getJson(url)).assertOk());
}

const check = async (workspace: Workspace, url: string, to: Machine): Promise<Bag> => bag((await send(workspace, `${url}/move-check`, { to: to.id })).assertOk());

const verb = async (action: string): Promise<string> => (await ActivityLine.describe((await Activity.query().where('action', action).sole()) as Activity, false)).verb;

beforeEach(() => {
    app.instance('sleep', { usleep: () => undefined });
});

/** What a daemon says about its machine. */
const wholeFacts = (hostname: string, boot: number, more: Bag = {}): Bag => ({ hostname, os: 'ubuntu', os_version: '24.04', arch: 'x86_64', boot_ts: boot, memory_bytes: 8 * GB, ...more });

const HETZNER = { hosting: { provider: 'Hetzner', region: 'fsn1' } };
const DIGITALOCEAN = { hosting: { provider: 'DigitalOcean', region: 'lon1' } };

/**
 * Two machines in one workspace: move-test-a runs an app ServerOS deployed
 * and is in use, move-test-b is fresh, with the same OS and room to spare.
 */
async function wholeSetup(): Promise<Setup> {
    config({
        'daemon.commands_enabled': true,
        'daemon.gateway_internal_url': 'http://127.0.0.1:8090',
        'daemon.gateway_secret': 'test-gateway-secret',
        'serveros.moves': true,
    });
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202) });
    app.instance(
        ReceiverKey.phpClass,
        new (class extends ReceiverKey {
            override async generate() {
                return { private: '-----BEGIN OPENSSH PRIVATE KEY-----\nwhole-private\n-----END OPENSSH PRIVATE KEY-----\n', public: WHOLE_PUBLIC_KEY };
            }
        })(),
    );

    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const from = await MachineFactory.new().for(workspace).create({ name: 'move-test-a', ip_address: '203.0.113.10', provider: 'Hetzner' });
    await from
        .forceFill({
            uid: Str.uuid(),
            certificate_serial: 'aaaa1111',
            region: 'fsn1',
            last_seen_at: now(),
            connected_at: now().subDay(),
            daemon_version: 'v0.1.1-pre.62',
            facts: wholeFacts('move-test-a', 1_700_000_000, HETZNER),
            disks: [{ mount: '/', used: 30 * GB, total: 80 * GB }],
            disk_percent: 38,
            app_settings: { shop: { deploy_on_push: true } },
            backup_schedule: 'daily',
            alert_state: { disk: 1_700_000_000, services: { down: { 'docker:web': 1_700_000_000 } } },
            inventory: {
                services: [
                    { key: 'docker:web', name: 'serveros-shop-aaaaaaaaaaaa', kind: 'app', status: 'running', managed: true, origin: 'created', details: { managed: 'true', backup: 'tar' } },
                    { key: 'systemd:nginx.service', name: 'nginx', kind: 'web_server', status: 'running', details: { unit: 'nginx.service' } },
                ],
            },
            traffic_sites: { at: 1_700_000_000, sites: [{ site: 'nginx.blog', server: 'nginx', names: ['blog.example.org', '_', 'localhost'] }] },
        })
        .save();
    await DaemonJob.query().create({
        id: Str.uuid(), machine_id: from.id, user_id: workspace.owner_id, kind: 'deploy', service: 'shop', state: 'succeeded',
        command: { job: { type: 'deploy', service: 'shop', repo: 'https://github.com/acme/shop', commit: 'a'.repeat(40), domains: ['shop.example.com'], port: 3000 } },
    });

    const to = await MachineFactory.new().for(workspace).create({ name: 'move-test-b', ip_address: '203.0.113.20', provider: 'DigitalOcean' });
    await to
        .forceFill({
            uid: Str.uuid(),
            certificate_serial: 'bbbb2222',
            region: 'lon1',
            last_seen_at: now(),
            connected_at: now().subHour(),
            daemon_version: 'v0.1.1-pre.62',
            facts: wholeFacts('move-test-b', 1_700_050_000, DIGITALOCEAN),
            disks: [{ mount: '/', used: 3 * GB, total: 160 * GB }],
            disk_percent: 2,
            inventory: {
                services: [
                    // What a fresh cloud machine runs of its own: none of it counts.
                    { key: 'systemd:qemu-guest-agent.service', name: 'qemu-guest-agent', kind: 'other', status: 'running', details: { origin: 'distribution package' } },
                    { key: 'systemd:docker.service', name: 'docker', kind: 'other', status: 'running', details: { origin: 'distribution package' } },
                ],
                listeners: [],
            },
        })
        .save();

    return [workspace, (await from.fresh())!, (await to.fresh())!, workspace.url(`machines/${from.id}`)];
}

const wholeJobs = (machine: Machine, kind: string): Promise<DaemonJob[]> =>
    DaemonJob.query().where('machine_id', machine.id).where('kind', kind).oldest().get() as Promise<DaemonJob[]>;

/**
 * Finishes a job the way its machine does: reported to the gateway by the
 * daemon that has it, which runs everything that follows a finished job.
 */
async function wholeFinish(job: DaemonJob, state = 'succeeded', result: Bag = {}, error: string | null = null): Promise<void> {
    const machine = (await Machine.query().findOrFail((await job.refresh()).machine_id)) as Machine;
    (
        await withHeaders(SECRET).postJson(`/api/gateway/machines/${machine.uid}/ingest`, {
            envelopes: [{ v: 1, kind: 'job_update', payload: { job_id: job.id, state, result, ...(error === null ? {} : { error: { message: error } }) } }],
        })
    ).assertOk();
}

async function wholeHello(serial: string, uid: string, facts: Bag): Promise<TestResponse> {
    return (await postJson('/api/gateway/hello', { serial, hello: { machine_id: uid, daemon_version: 'v0.1.1-pre.62', supported_majors: [1], facts } }, SECRET)).assertOk();
}

const RECEIVER_SAYS = { host_key: WHOLE_HOST_KEY, free_bytes: 157 * GB, os: { id: 'ubuntu', version_id: '24.04' }, arch: 'x86_64' };
const RECEIVER = { user: 'serveros-clone', ...RECEIVER_SAYS };

/** A whole-machine move with its copy made. */
async function wholeReady(before: Before | null = null): Promise<Ready> {
    const [workspace, from, to, url] = await wholeSetup();
    if (before !== null) await before(workspace, from, to);
    (await send(workspace, `${url}/moves`, { to: to.id })).assertAccepted().assertJsonPath('mode', 'machine');
    const move = await onlyMove();
    await wholeFinish((await wholeJobs(to, 'clone_receiver'))[0], 'succeeded', { ...RECEIVER, staging: '/var/lib/serveros/clone/root' });
    await wholeFinish((await wholeJobs(from, 'clone_send'))[0], 'succeeded', { stopped: [], bytes: 31 * GB, files: 412_000, seconds: 1800 });

    return [workspace, from, to, url, await move.refresh()];
}

/** Switched over up to the destination's restart: the last copy is made and put in place. */
async function wholeRestarting(before: Before | null = null): Promise<Ready> {
    const [workspace, from, to, url, move] = await wholeReady(before);
    (await send(workspace, `${url}/moves/${move.id}/switch`)).assertOk().assertJsonPath('state', 'switching');
    await wholeFinish((await wholeJobs(from, 'clone_send'))[1], 'succeeded', { stopped: ['docker.service', 'nginx.service', 'cron.service'], bytes: 2 * GB, files: 900, seconds: 40 });
    await wholeFinish((await wholeJobs(to, 'clone_apply'))[0], 'succeeded', { files: 412_100, stopped: ['docker.service'], rebooting: true });

    return [workspace, from, to, url, await move.refresh()];
}

/** The destination comes back from its restart, a minute later, and says hello. */
async function wholeBack(to: Machine): Promise<TestResponse> {
    travel(1).minutes();

    return wholeHello(String(to.certificate_serial), String(to.uid), wholeFacts('move-test-b', 1_700_090_000, DIGITALOCEAN));
}

async function wholeSwitched(before: Before | null = null): Promise<[...Ready, uids: { a: string; b: string }]> {
    const [workspace, from, to, url, move] = await wholeRestarting(before);
    const uids = { a: String(from.uid), b: String(to.uid) };
    (await wholeBack(to)).assertJsonPath('machine_id', uids.b);
    expect((await move.refresh()).state).toBe('switched');

    return [workspace, await from.refresh(), await to.refresh(), url, move, uids];
}

const requests = (): ClientRequest[] => Http.recorded().map(([request]) => request);

/** What the panel asked the gateway to do, with the uid of the machine it went to. */
function wholeControls(type: string): Bag[] {
    return requests()
        .filter((r) => r.url().endsWith('/control'))
        .map((r) => ({ uid: r.url().split('/machines/')[1].split('/control')[0], ...(r.data() as Bag).control }))
        .filter((control) => control.type === type);
}

async function wholeCloudflare(workspace: Workspace): Promise<FakeCloudflare> {
    const cloudflare = FakeCloudflare.install(false);
    cloudflare.zone('example.com');
    await workspace.integrations().create({
        provider: 'cloudflare',
        label: 'Acme',
        credentials: { token: FakeCloudflare.TOKEN },
        fingerprint: Integration.fingerprintOf('cloudflare', { token: FakeCloudflare.TOKEN }),
        meta: { account: 'Acme', zones: 1 },
        status: Integration.CONNECTED,
        last_checked_at: now(),
    });

    return cloudflare;
}

test('a fresh machine with the same OS and room to spare takes the whole machine, and the check says what that means', async () => {
    const [workspace, , to, url] = await wholeSetup();

    const found = await check(workspace, url, to);

    expect(found.mode).toBe('machine');
    expect(found.machine.ready).toBe(true);
    expect(found.machine.blocking).toEqual([]);
    const warnings = found.machine.warnings.join('\n');
    expect(warnings).toContain('move-test-b takes move-test-a’s users, SSH keys and firewall rules, and keeps its own kernel, network settings and hostname.');
    expect(warnings).toContain('The old machine is kept as “move-test-a (old)”, stopped');
    expect(warnings).toContain('Point shop.example.com, blog.example.org at 203.0.113.20 once it has switched over.');
    // Moving only the apps is still checked as before.
    expect(found.ready).toBe(true);
    expect(found.apps.map((a: Bag) => a.name)).toEqual(['shop']);
    expect(await DaemonJob.query().where('kind', '!=', 'deploy').exists()).toBe(false);
});

type Change = (from: Machine, to: Machine) => Promise<unknown>;
const services = (list: Bag[]) => ({ inventory: { services: list } });
const blogDeploy = (to: Machine, more: Bag = {}) => DaemonJob.query().create({ id: Str.uuid(), machine_id: to.id, kind: 'deploy', service: 'blog', state: 'succeeded', command: { job: {} }, ...more });

pestTest<[Change, string]>(
    'a destination that isn’t fresh, has another OS or too little disk, or an old daemon keeps a move to the apps, and says why',
    {
        'another OS release': [
            (_from, to) => to.forceFill({ facts: wholeFacts('move-test-b', 1, { os_version: '22.04' }) }).save(),
            'move-test-a runs ubuntu 24.04 x86_64 and move-test-b runs ubuntu 22.04 x86_64.',
        ],
        'another architecture': [(_from, to) => to.forceFill({ facts: wholeFacts('move-test-b', 1, { arch: 'aarch64' }) }).save(), 'move-test-b runs ubuntu 24.04 aarch64'],
        'a container': [
            (_from, to) => to.forceFill(services([{ key: 'docker:abc', name: 'redis', kind: 'cache', status: 'running', details: [] }])).save(),
            'move-test-b already runs redis. A whole machine moves only to a fresh one',
        ],
        'a web server': [
            (_from, to) => to.forceFill(services([{ key: 'systemd:nginx.service', name: 'nginx', kind: 'web_server', status: 'running', details: { origin: 'distribution package' } }])).save(),
            'move-test-b already runs nginx.',
        ],
        'a unit of someone’s own': [
            (_from, to) => to.forceFill(services([{ key: 'systemd:worker.service', name: 'worker', kind: 'other', status: 'running', details: { origin: 'user-created unit' } }])).save(),
            'move-test-b already runs worker.',
        ],
        'an app ServerOS deployed': [(_from, to) => blogDeploy(to), 'ServerOS has deployed apps on move-test-b.'],
        'an app still being deployed': [(_from, to) => blogDeploy(to, { state: 'running' }), 'ServerOS has deployed apps on move-test-b.'],
        'an app deployed since its last scan': [
            async (_from, to) => {
                await to.forceFill({ inventory_scanned_at: now().subHour() }).save();
                await blogDeploy(to, { finished_at: now().subMinutes(5) });
            },
            'ServerOS has deployed apps on move-test-b.',
        ],
        'not scanned yet': [(_from, to) => to.forceFill({ inventory: null }).save(), 'ServerOS doesn’t know what move-test-b runs yet.'],
        'too little disk': [
            (_from, to) => to.forceFill({ disks: [{ mount: '/', used: 2 * GB, total: 34 * GB }] }).save(),
            'move-test-b has 32 GB free, and everything on move-test-a takes 30 GB. Pick a machine with more disk.',
        ],
        // Every real filesystem comes along, a data disk under /mnt too; a separate /boot stays behind.
        'a data disk on the source': [
            (from) =>
                from
                    .forceFill({
                        disks: [
                            { mount: '/', used: 30 * GB, total: 80 * GB },
                            { mount: '/boot', used: GB, total: 2 * GB },
                            { mount: '/mnt/data', used: 120 * GB, total: 200 * GB },
                        ],
                    })
                    .save(),
            'move-test-b has 157 GB free, and everything on move-test-a takes 150 GB.',
        ],
        // The copy lands where the receiver keeps it: room on another disk doesn't count.
        'room only on another disk': [
            (_from, to) =>
                to
                    .forceFill({
                        disks: [
                            { mount: '/', used: 3 * GB, total: 20 * GB },
                            { mount: '/mnt/volume', used: 0, total: 500 * GB },
                        ],
                    })
                    .save(),
            'move-test-b has 17 GB free, and everything on move-test-a takes 30 GB.',
        ],
        'an older daemon': [(from) => from.forceFill({ daemon_version: 'v0.1.1-pre.61' }).save(), 'move-test-a’s daemon is too old to copy a whole machine.'],
        'an offline destination': [(_from, to) => to.forceFill({ last_seen_at: now().subMinutes(5) }).save(), 'move-test-b is offline'],
    },
    async (change, reason) => {
        const [workspace, from, to, url] = await wholeSetup();
        await change(from, to);

        const found = await check(workspace, url, to);

        expect(found.mode).toBe('apps');
        expect(found.machine.ready).toBe(false);
        expect(found.machine.blocking.join('\n')).toContain(reason);
    },
);

test('a panel that turns whole-machine moves off keeps every move to the apps', async () => {
    const [workspace, , to, url] = await wholeSetup();
    config({ 'daemon.machine_clone_since': '' });

    expect((await check(workspace, url, to)).mode).toBe('apps');
    expect(DaemonJobQueue.canCloneMachine(to)).toBe(false);
});

test('a whole machine is copied while it runs, then switched over: last copy, put in place, restarted, and the new machine takes over', async () => {
    Event.fake([MachinesSwapped]);
    const [workspace, from, to, url] = await wholeSetup();
    const uids = { a: String(from.uid), b: String(to.uid) };

    const started = bag((await send(workspace, `${url}/moves`, { to: to.id })).assertAccepted());
    expect(started).toMatchObject({ mode: 'machine', state: 'copying' });
    expect(started.clone.step).toBe('receiver');
    expect(JSON.stringify(started)).not.toContain('whole-private');
    expect(((await Activity.query().where('action', 'machine.move_start').sole()) as Activity).meta).toMatchObject({ to: 'move-test-b', mode: 'machine' });
    expect(await verb('machine.move_start')).toBe('started moving');
    // Nothing of the apps is deployed: the copy brings everything.
    expect(await wholeJobs(to, 'deploy')).toEqual([]);

    const receiver = await wholeJobs(to, 'clone_receiver');
    expect(receiver.map(jobIn)).toEqual([{ type: 'clone_receiver', public_key: WHOLE_PUBLIC_KEY }]);
    expect(timeoutOf(receiver[0])).toBe(600);
    await wholeFinish(receiver[0], 'succeeded', { ...RECEIVER, staging: '/var/lib/serveros/clone/root' });

    // The first copy, while everything runs, into the destination's staging folder with its host key pinned.
    const sent = await wholeJobs(from, 'clone_send');
    expect(sent).toHaveLength(1);
    expect(jobIn(sent[0])).toMatchObject({ type: 'clone_send', host: '203.0.113.20', port: 22, user: 'serveros-clone', host_key: WHOLE_HOST_KEY, final: false });
    expect(jobIn(sent[0]).private_key).toContain('whole-private');
    // A copy can take hours.
    expect(timeoutOf(sent[0])).toBe(6 * 3600);
    await sent[0].forceFill({ state: 'running', progress: 42, phase: 'copying' }).save();
    const move = await onlyMove();
    const moveUrl = `${url}/moves/${move.id}`;
    expect((await read(workspace, moveUrl)).clone).toMatchObject({ step: 'sending', progress: 42 });
    await wholeFinish(sent[0], 'succeeded', { stopped: [], bytes: 31 * GB, files: 412_000, seconds: 1800 });

    const ready = await read(workspace, moveUrl);
    expect(ready.state).toBe('ready');
    expect(ready.clone).toMatchObject({ step: 'ready', copied: { bytes: 31 * GB, files: 412_000 }, oldName: 'move-test-a (old)' });
    expect(ready.clone.domains).toMatchObject({ tunnel: false, cloudflare: [], manual: ['shop.example.com', 'blog.example.org'] });
    expect(ready.can).toMatchObject({ switch: true, cancel: true, rollBack: false });

    // The switch-over: the last copy stops the writers first.
    (await send(workspace, `${moveUrl}/switch`)).assertOk().assertJsonPath('state', 'switching');
    const final = (await wholeJobs(from, 'clone_send'))[1];
    expect(jobIn(final).final).toBe(true);
    expect(timeoutOf(final)).toBe(6 * 3600);
    expect(await verb('machine.move_switch')).toBe('switched over');
    await wholeFinish(final, 'succeeded', { stopped: ['docker.service', 'nginx.service', 'cron.service'], bytes: 2 * GB, files: 900, seconds: 40 });

    // Then the destination puts it in place and restarts.
    const apply = await wholeJobs(to, 'clone_apply');
    expect(apply.map(jobIn)).toEqual([{ type: 'clone_apply', reboot: true }]);
    expect(timeoutOf(apply[0])).toBe(30 * 60);
    await wholeFinish(apply[0], 'succeeded', { files: 412_100, stopped: ['docker.service'], rebooting: true });
    const restarting = await read(workspace, moveUrl);
    expect(restarting.clone).toMatchObject({ step: 'rebooting', stopped: 3, lastCopy: { bytes: 2 * GB, files: 900 } });
    expect(restarting.clone.backBy).not.toBeNull();

    // A hello from before the restart doesn't count.
    travel(10).seconds();
    await wholeHello('bbbb2222', uids.b, wholeFacts('move-test-b', 1_700_050_000));
    expect((await move.refresh()).state).toBe('switching');

    // Back from the restart: the rows swap, before anything it reports.
    (await wholeBack(to)).assertJsonPath('machine_id', uids.b);
    expect((await move.refresh()).state).toBe('switched');
    expect(move.switched_at).not.toBeNull();
    expect((await from.refresh()).toArray()).toMatchObject({
        name: 'move-test-a', uid: uids.b, certificate_serial: 'bbbb2222', ip_address: '203.0.113.20', provider: 'DigitalOcean', region: 'lon1',
    });
    expect((await to.refresh()).toArray()).toMatchObject({ name: 'move-test-a (old)', uid: uids.a, certificate_serial: 'aaaa1111', ip_address: '203.0.113.10', provider: 'Hetzner' });
    Event.assertDispatched(MachinesSwapped);

    (await send(workspace, `${moveUrl}/finish`)).assertOk().assertJsonPath('state', 'completed');
    expect(await Machine.query().whereKey(to.id).exists()).toBe(true);
    expect(await MachineMoves.active(from)).toBeNull();
    expect(await verb('machine.move_finish')).toBe('finished moving');
});

test('after the swap each daemon finds its own row: the source keeps its name, apps and settings on the new hardware', async () => {
    const [workspace, from, to] = await wholeRestarting();
    const integration = await workspace.integrations().create({
        provider: 'hetzner', label: 'Hetzner', credentials: { token: 'x' }, fingerprint: 'hetzner-x', meta: {}, status: Integration.CONNECTED,
    });
    const server = (await IntegrationServer.query().create({ integration_id: integration.id, machine_id: from.id, server_id: '42', name: 'move-test-a' })) as IntegrationServer;
    // A job each daemon has when the rows swap, and one the panel still holds for the source.
    const onOld = await DaemonJob.query().create({ id: Str.uuid(), machine_id: from.id, kind: 'discover', state: 'running', command: { job: { type: 'discover' } } });
    const held = await DaemonJob.query().create({
        id: Str.uuid(), machine_id: from.id, kind: 'deploy', service: 'shop', state: 'queued', held: true, command: { job: { type: 'deploy', service: 'shop' } },
    });
    const uids = { a: String(from.uid), b: String(to.uid) };

    await wholeBack(to);
    await from.refresh();
    await to.refresh();

    // The source's row: its role, now on the new hardware.
    expect(from.name).toBe('move-test-a');
    expect(from.uid).toBe(uids.b);
    expect(from.ip_address).toBe('203.0.113.20');
    expect(from.app_settings).toEqual({ shop: { deploy_on_push: true } });
    expect(from.backup_schedule).toBe('daily');
    expect((from.inventory as Bag).services[0].key).toBe('docker:web');
    expect((from.facts as Bag).hostname).toBe('move-test-b');
    expect(from.disks).toEqual([{ mount: '/', used: 3 * GB, total: 160 * GB }]);
    // Its services' alerts stay; the old disk's alert goes with the old disk.
    expect(from.alert_state).toEqual({ services: { down: { 'docker:web': 1_700_000_000 } } });
    expect(to.alert_state).toEqual({ disk: 1_700_000_000 });
    expect(await DaemonJob.query().where('machine_id', from.id).where('kind', 'deploy').where('state', 'succeeded').exists()).toBe(true);
    expect((await onOld.refresh()).machine_id).toBe(to.id);
    expect((await held.refresh()).machine_id).toBe(from.id);
    expect((await server.refresh()).machine_id).toBe(to.id);
    expect(from.rescan_wanted_at).not.toBeNull();
    // Its policy goes to the daemon it has now.
    expect(wholeControls('reconfigure').map((c) => c.uid)).toEqual(expect.arrayContaining([uids.b, uids.a]));

    // Each daemon's next hello and report land on the row that describes its hardware now.
    (await wholeHello('bbbb2222', uids.b, wholeFacts('move-test-b', 1_700_090_000))).assertJsonPath('machine_id', uids.b);
    (await wholeHello('aaaa1111', uids.a, wholeFacts('move-test-a', 1_700_000_000))).assertJsonPath('machine_id', uids.a);
    expect(((await from.refresh()).facts as Bag).hostname).toBe('move-test-b');
    expect(((await to.refresh()).facts as Bag).hostname).toBe('move-test-a');
    await wholeFinish(onOld);
    expect((await onOld.refresh()).state).toBe('succeeded');

    // A job sent to the source now goes to the new hardware's daemon.
    await DaemonJobQueue.make().queue(from, await ownerOf(workspace), 'discover', { type: 'discover' }, null);
    Http.assertSent((r: ClientRequest) => r.url().includes(`/machines/${uids.b}`) && (r.data() as Bag).command?.job?.type === 'discover');
});

test('Cloudflare records of the source point at its new address after the swap, and back on a rollback', async () => {
    let cloudflare!: FakeCloudflare;
    const [workspace, from, , url, move] = await wholeSwitched(async (owned, source) => {
        cloudflare = await wholeCloudflare(owned);
        await CloudflareDns.make().point(source, 'shop', ['shop.example.com']);
    });
    const pointsAt = () => cloudflare.recordsNamed('shop.example.com').map((r) => r.content);
    expect(pointsAt()).toEqual(['203.0.113.20']);
    expect(((await IntegrationDnsRecord.query().sole()) as IntegrationDnsRecord).machine_id).toBe(from.id);

    const shown = await read(workspace, `${url}/moves/${move.id}`);
    expect(shown.clone.domains).toEqual({ tunnel: false, cloudflare: ['shop.example.com'], manual: ['blog.example.org'] });
    expect(shown.from.address).toBe('203.0.113.20');

    (await send(workspace, `${url}/moves/${move.id}/rollback`)).assertOk();
    expect(pointsAt()).toEqual(['203.0.113.10']);
});

test('a source with a Cloudflare Tunnel needs no DNS change', async () => {
    const [workspace, from, to, url] = await wholeSetup();
    await from.forceFill({ tunnel: { provider: 'cloudflare', tunnel_id: 'abc', state: 'connected', plain_http: true, since: now().toIso8601String() } }).save();

    const warnings = (await check(workspace, url, to)).machine.warnings.join('\n');
    expect(warnings).toContain('Cloudflare Tunnel, which moves with everything else, so DNS needs no change');
    expect(warnings).not.toContain('Point shop.example.com');
});

test('a last copy that fails stops the switch-over with nothing changed, and is sent again on a retry', async () => {
    const [workspace, from, to, url, move] = await wholeReady();
    (await send(workspace, `${url}/moves/${move.id}/switch`)).assertOk();

    await wholeFinish((await wholeJobs(from, 'clone_send'))[1], 'failed', {}, 'rsync: connection unexpectedly closed (code 12)');
    const shown = await read(workspace, `${url}/moves/${move.id}`);
    expect(shown.state).toBe('failed');
    expect(shown.error).toContain('The last copy failed: rsync: connection unexpectedly closed (code 12)');
    expect(shown.error).toContain('move-test-a starts what it stopped again, so nothing has changed.');
    expect(shown.can).toMatchObject({ retry: true, rollBack: true, cancel: false });
    expect(await wholeJobs(to, 'clone_apply')).toEqual([]);

    (await send(workspace, `${url}/moves/${move.id}/retry`)).assertOk().assertJsonPath('state', 'switching');
    const sends = await wholeJobs(from, 'clone_send');
    expect(sends).toHaveLength(3);
    expect(jobIn(sends[2]).final).toBe(true);

    // Rolled back instead: nothing was stopped or put in place, so the destination only clears the copy.
    await wholeFinish(sends[2], 'failed', {}, 'rsync: no space left on device');
    (await send(workspace, `${url}/moves/${move.id}/rollback`)).assertOk().assertJsonPath('state', 'rolling_back');
    expect(await wholeJobs(from, 'clone_start')).toEqual([]);
    expect(await wholeJobs(to, 'clone_stop')).toEqual([]);
    const cleanup = await wholeJobs(to, 'clone_cleanup');
    expect(cleanup.map(jobIn)).toEqual([{ type: 'clone_cleanup', public_key: WHOLE_PUBLIC_KEY }]);
    await wholeFinish(cleanup[0]);
    expect((await move.refresh()).toArray()).toMatchObject({ state: 'rolled_back', error: null });
});

test('a destination that doesn’t come back from its restart in time fails the move, which is waited for again on a retry', async () => {
    const [workspace, from, to, url, move] = await wholeRestarting();

    travel(11).minutes();
    await tick();
    expect((await move.refresh()).state).toBe('failed');
    expect(move.error).toBe(
        'move-test-b didn’t come back within 10 minutes of restarting. Check it at your provider. Once it’s back, try again, or roll back to start move-test-a’s services again.',
    );
    expect((await from.refresh()).name).toBe('move-test-a');
    expect((await to.refresh()).name).toBe('move-test-b');

    // A hello now, while the move has failed, swaps nothing on its own.
    const uid = String(to.uid);
    await wholeBack(to);
    expect((await move.refresh()).state).toBe('failed');
    expect((await to.refresh()).uid).toBe(uid);

    // Tried again: it's back, so it takes over.
    (await send(workspace, `${url}/moves/${move.id}/retry`)).assertOk().assertJsonPath('state', 'switched');
    expect((await from.refresh()).uid).toBe(uid);
    expect((await to.refresh()).name).toBe('move-test-a (old)');
});

test('rolling back before the swap starts what the last copy stopped and stops the new machine', async () => {
    const [workspace, from, to, url, move] = await wholeRestarting();
    const uids = { a: String(from.uid), b: String(to.uid) };

    (await send(workspace, `${url}/moves/${move.id}/rollback`)).assertOk().assertJsonPath('state', 'rolling_back');

    const start = await wholeJobs(from, 'clone_start');
    const stop = await wholeJobs(to, 'clone_stop');
    const cleanup = await wholeJobs(to, 'clone_cleanup');
    expect(start.map(jobIn)).toEqual([{ type: 'clone_start', units: ['docker.service', 'nginx.service', 'cron.service'] }]);
    expect(stop.map(jobIn)).toEqual([{ type: 'clone_stop', disable: true }]);
    expect(cleanup).toHaveLength(1);
    expect([start[0], stop[0], cleanup[0]].map(timeoutOf)).toEqual([300, 300, 300]);

    await wholeFinish(start[0], 'succeeded', { started: ['docker.service', 'nginx.service'], failed: [{ unit: 'cron.service', error: 'Unit cron.service not found.' }] });
    expect((await move.refresh()).state).toBe('rolling_back');
    await wholeFinish(stop[0], 'succeeded', { stopped: ['docker.service'] });
    await wholeFinish(cleanup[0], 'succeeded', { removed: true });

    expect((await move.refresh()).state).toBe('rolled_back');
    expect(move.error).toBe('These didn’t start on move-test-a, so start them yourself: cron.service: Unit cron.service not found.');
    expect((await from.refresh()).uid).toBe(uids.a);
    expect((await to.refresh()).uid).toBe(uids.b);
    expect(to.name).toBe('move-test-b');

    // The new machine, back from its restart later, stays as it is: nothing swaps.
    await wholeBack(to);
    expect((await to.refresh()).uid).toBe(uids.b);
});

test('rolling back after the swap swaps back, starts the old machine and stops the new one', async () => {
    const [workspace, from, to, url, move, uids] = await wholeSwitched();
    expect(from.uid).toBe(uids.b);
    // The old machine's daemon kept reporting, to the row it has now.
    await to.forceFill({ last_seen_at: now() }).save();

    (await send(workspace, `${url}/moves/${move.id}/rollback`)).assertOk();

    // The rows are as they were, the destination with its own name again.
    expect((await from.refresh()).toArray()).toMatchObject({ uid: uids.a, ip_address: '203.0.113.10', name: 'move-test-a' });
    expect((await to.refresh()).toArray()).toMatchObject({ uid: uids.b, ip_address: '203.0.113.20', name: 'move-test-b' });

    // The old machine starts what stopped, through the daemon it has; the new one stops everything.
    await wholeFinish((await wholeJobs(from, 'clone_start'))[0], 'succeeded', { started: ['docker.service', 'nginx.service', 'cron.service'], failed: [] });
    await wholeFinish((await wholeJobs(to, 'clone_stop'))[0], 'succeeded', { stopped: ['docker.service', 'nginx.service'] });
    await wholeFinish((await wholeJobs(to, 'clone_cleanup'))[0], 'succeeded', { removed: true });
    const sentStart = requests().find((r) => (r.data() as Bag).command?.job?.type === 'clone_start');
    expect(sentStart?.url()).toContain(`/machines/${uids.a}`);
    expect((await move.refresh()).toArray()).toMatchObject({ state: 'rolled_back', error: null });
});

test('a rollback while the new machine is offline ends once the old one is back up, and stops the new one when it returns', async () => {
    const [workspace, from, to, url, move] = await wholeRestarting();
    await to.forceFill({ disconnected_at: now() }).save();

    (await send(workspace, `${url}/moves/${move.id}/rollback`)).assertOk();
    expect(await wholeJobs(to, 'clone_stop')).toEqual([]);
    await wholeFinish((await wholeJobs(from, 'clone_start'))[0], 'succeeded', { started: ['docker.service', 'nginx.service', 'cron.service'], failed: [] });
    expect((await move.refresh()).toArray()).toMatchObject({
        state: 'rolled_back',
        error: 'move-test-b is offline. ServerOS stops everything the copy started on it once it’s back.',
    });

    // Its hello brings the stop.
    await wholeBack(to);
    const stop = await wholeJobs(to, 'clone_stop');
    expect(stop).toHaveLength(1);
    await wholeFinish(stop[0]);
    await wholeFinish((await wholeJobs(to, 'clone_cleanup'))[0]);
    expect((await move.refresh()).toArray()).toMatchObject({ state: 'rolled_back', error: null });
});

test('cancelling stops a copy on its way and clears the copy off the destination', async () => {
    const [workspace, from, to, url] = await wholeSetup();
    (await send(workspace, `${url}/moves`, { to: to.id })).assertAccepted();
    const move = await onlyMove();
    await wholeFinish((await wholeJobs(to, 'clone_receiver'))[0], 'succeeded', RECEIVER);
    const copy = (await wholeJobs(from, 'clone_send'))[0];
    await copy.forceFill({ state: 'running', acknowledged_at: now() }).save();

    (await send(workspace, `${url}/moves/${move.id}/cancel`)).assertOk().assertJsonPath('state', 'cancelled');

    expect((await copy.refresh()).state).toBe('cancelled');
    expect(wholeControls('cancel_job')).toHaveLength(1);
    expect(wholeControls('cancel_job')[0]).toMatchObject({ uid: from.uid, job_id: copy.id });
    const cleanup = await wholeJobs(to, 'clone_cleanup');
    expect(cleanup.map(jobIn)).toEqual([{ type: 'clone_cleanup', public_key: WHOLE_PUBLIC_KEY }]);

    // One that fails is sent again on the tick, then left to the person.
    await wholeFinish(cleanup[0], 'failed', {}, 'rm: cannot remove: Device or resource busy');
    await tick();
    const again = await wholeJobs(to, 'clone_cleanup');
    expect(again).toHaveLength(2);
    await wholeFinish(again[1]);
    expect((await move.refresh()).clone?.cleanup?.state).toBe('done');
    expect(move.error).toBeNull();
    expect(await MachineMoves.active(from)).toBeNull();
});

test('a receiver on another OS release or with too little room stops the move before anything is copied', async () => {
    const [workspace, from, to, url] = await wholeSetup();
    (await send(workspace, `${url}/moves`, { to: to.id })).assertAccepted();
    const move = await onlyMove();

    await wholeFinish((await wholeJobs(to, 'clone_receiver'))[0], 'succeeded', { ...RECEIVER, free_bytes: 10 * GB });

    expect((await move.refresh()).toArray()).toMatchObject({
        state: 'failed',
        error: 'move-test-b has 10 GB free, and everything on move-test-a takes 30 GB. Pick a machine with more disk.',
    });
    expect(await wholeJobs(from, 'clone_send')).toEqual([]);
});

test('nothing deploys on the destination during the move, or on the source while it switches over', async () => {
    const [workspace, from, to, url, move] = await wholeReady();
    const owner = await ownerOf(workspace);
    const deploy = (machine: Machine) => DaemonJobQueue.make().deploy(machine, owner, { type: 'deploy', service: 'shop', repo: 'https://github.com/acme/shop', commit: 'b'.repeat(40) });

    await expect(deploy(to)).rejects.toThrow('move-test-b is taking everything on move-test-a in a move.');
    // While copying, the source still deploys: the last copy takes it along.
    expect((await deploy(from)).kind).toBe('deploy');

    (await send(workspace, `${url}/moves/${move.id}/switch`)).assertOk();
    await expect(deploy(from)).rejects.toThrow('move-test-a is switching over to move-test-b in a move.');
    expect(await MachineMoves.scalingRefusal(from, 'shop')).toBe('move-test-a is switching over to move-test-b in a move. Try again once it has switched over or rolled back.');
    expect(await MachineMoves.busy(to, from)).toBe('move-test-a is moving to move-test-b. Finish that move first.');
    expect(await MachineMoves.blocksRemoval(to)).not.toBeNull();
});

test('a move of only the apps is still there for a machine that could move whole', async () => {
    const [workspace, , to, url] = await wholeSetup();

    const started = bag((await send(workspace, `${url}/moves`, { to: to.id, mode: 'apps' })).assertAccepted());

    expect(started).toMatchObject({ mode: 'apps', state: 'copying', clone: null });
    expect(started.apps.map((a: Bag) => a.name)).toEqual(['shop']);
    expect(await wholeJobs(to, 'clone_receiver')).toEqual([]);
    expect(await wholeJobs(to, 'deploy')).toHaveLength(1);

    (await send(workspace, `${url}/moves`, { to: to.id, mode: 'whatever' })).assertJsonValidationErrors('mode');
});

test('a whole-machine move refuses to start when the destination doesn’t qualify', async () => {
    const [workspace, , to, url] = await wholeSetup();
    await to.forceFill({ facts: wholeFacts('move-test-b', 1, { os_version: '22.04' }) }).save();

    (await send(workspace, `${url}/moves`, { to: to.id, mode: 'machine' }))
        .assertStatus(409)
        .assertJsonPath('error', 'move-test-a runs ubuntu 24.04 x86_64 and move-test-b runs ubuntu 22.04 x86_64. A whole machine moves only to one with the same OS release and architecture.');
    expect(await MachineMove.query().exists()).toBe(false);
});

test('a long copy isn’t given up on while it’s quiet, only once its own time is up', async () => {
    const [workspace, from, to, url] = await wholeSetup();
    (await send(workspace, `${url}/moves`, { to: to.id })).assertAccepted();
    const move = await onlyMove();
    await wholeFinish((await wholeJobs(to, 'clone_receiver'))[0], 'succeeded', RECEIVER);
    const copy = (await wholeJobs(from, 'clone_send'))[0];
    await copy.forceFill({ state: 'running' }).save();

    // An hour without a word, and the source missed its last poll: still copying.
    travel(1).hours();
    await Machine.query().whereKey(to.id).update({ last_seen_at: now() });
    await tick();
    expect((await move.refresh()).state).toBe('copying');
    expect((await copy.refresh()).isStale()).toBe(false);

    // Past its six hours and a margin: the move stops waiting.
    travel(5).hours();
    travel(16).minutes();
    await Machine.query().whereKey([from.id, to.id]).update({ last_seen_at: now() });
    await tick();

    expect((await move.refresh()).state).toBe('failed');
    expect(move.error).toContain('move-test-a stopped reporting on the job');
});

test('the copy is sent as the account the receiver names, and a receiver that names none stops the move', async () => {
    const [workspace, from, to, url] = await wholeSetup();
    (await send(workspace, `${url}/moves`, { to: to.id })).assertAccepted();
    const move = await onlyMove();

    await wholeFinish((await wholeJobs(to, 'clone_receiver'))[0], 'succeeded', { user: 'copy-in', ...RECEIVER_SAYS });
    expect(jobIn((await wholeJobs(from, 'clone_send'))[0]).user).toBe('copy-in');

    (await send(workspace, `${url}/moves/${move.id}/cancel`)).assertOk();
    (await send(workspace, `${url}/moves`, { to: to.id })).assertAccepted();
    const again = (await MachineMove.query().latest('id').first()) as MachineMove;
    await wholeFinish((await wholeJobs(to, 'clone_receiver'))[1], 'succeeded', RECEIVER_SAYS);

    expect((await again.refresh()).toArray()).toMatchObject({ state: 'failed', error: 'move-test-b didn’t say which account to send the copy to.' });
    expect(await wholeJobs(from, 'clone_send')).toHaveLength(1);
});

test('what a whole-machine move says comes in the person’s language', () => {
    const source = ['MachineCloneCheck.ts', 'MachineClones.ts', 'MachineMoves.ts'].map((file) => fs.readFileSync(basePath(`src/server/support/Machines/${file}`), 'utf8')).join('');
    const found = [...source.matchAll(/(?:\bsay|transChoice|__)\(\s*'([^']+)'/gu)].map((match) => match[1]);
    expect(found.length).toBeGreaterThan(30);
    for (const code of ['de', 'es', 'hi', 'zh-CN']) {
        const strings = JSON.parse(fs.readFileSync(langPath(`${code}.json`), 'utf8')) as Bag;
        expect(found.filter((text) => !(text in strings)), `lang/${code}.json doesn’t have every string of a whole-machine move`).toEqual([]);
    }
});

test('apps deployed on the destination and removed before its last scan don’t stop a whole-machine move', async () => {
    const [workspace, , to, url] = await wholeSetup();
    await blogDeploy(to, { finished_at: now().subDay() });
    await to.forceFill({ inventory_scanned_at: now().subHour() }).save();

    const found = await check(workspace, url, to);

    expect(found.mode).toBe('machine');
    expect(found.machine.ready).toBe(true);
});

test('a stopped one-shot unit from the provider’s image doesn’t stop a whole-machine move', async () => {
    const [workspace, , to, url] = await wholeSetup();
    await to
        .forceFill(
            services([
                { key: 'systemd:acme-net-revision.service', name: 'acme-net-revision', kind: 'other', status: 'stopped', details: { origin: 'user-created unit' } },
                { key: 'systemd:qemu-guest-agent.service', name: 'qemu-guest-agent', kind: 'other', status: 'running', details: { origin: 'distribution package' } },
            ]),
        )
        .save();

    const found = await check(workspace, url, to);

    expect(found.mode).toBe('machine');
    expect(found.machine.ready).toBe(true);
});
