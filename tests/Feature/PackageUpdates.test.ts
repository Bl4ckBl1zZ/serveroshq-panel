/** tests/Feature/PackageUpdatesTest.php */
import crypto from 'node:crypto';
import { expect, test } from 'vitest';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, deleteJson, get, getJson, postJson, travel, withHeaders } from '@tests/harness';
import { artisan } from '@/server/console/kernel';
import { Plan } from '@/server/enums/Plan';
import { Http } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { Activity } from '@/server/models/Activity';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import { MachinePackageUpdate } from '@/server/models/MachinePackageUpdate';
import { MachineVulnerability } from '@/server/models/MachineVulnerability';
import { PackageRollout } from '@/server/models/PackageRollout';
import type { User } from '@/server/models/User';
import { Vulnerability } from '@/server/models/Vulnerability';
import type { Workspace } from '@/server/models/Workspace';
import { PackageRollouts } from '@/server/support/Machines/PackageRollouts';
import { PackageUpdates } from '@/server/support/Machines/PackageUpdates';

type Bag = Record<string, unknown>;

async function pkgWorkspace(): Promise<Workspace> {
    config({ 'daemon.commands_enabled': true, 'daemon.gateway_internal_url': 'http://127.0.0.1:8090', 'daemon.gateway_secret': 'test-gateway-secret' });
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202) });

    return WorkspaceFactory.new().onPlan(Plan.Business).create();
}

async function pkgMachine(workspace: Workspace, name: string, attributes: Bag = {}): Promise<Machine> {
    const machine = await MachineFactory.new().for(workspace).create({ name });
    await machine
        .forceFill({
            uid: crypto.randomUUID(),
            last_seen_at: now(),
            connected_at: now().subDay(),
            daemon_version: 'v0.1.1-pre.26',
            os_release: { id: 'ubuntu', version_id: '24.04', pretty_name: 'Ubuntu 24.04.1 LTS' },
            ...attributes,
        })
        .save();

    return machine;
}

async function pkgSnapshot(machine: Machine, packages: Record<string, [string, string, boolean?]>, extra: Bag = {}): Promise<DaemonJob> {
    const job = await DaemonJob.query().create({
        id: crypto.randomUUID(),
        machine_id: machine.id,
        kind: 'package_updates',
        state: 'succeeded',
        log: [],
        command: { job: { type: 'package_updates', apply: false, security_only: false } },
        result: {
            manager: 'apt',
            upgradable: [],
            security: [],
            reboot_required: false,
            applied: false,
            held: [],
            packages: Object.entries(packages).map(([name, p]) => ({ name, installed: p[0], candidate: p[1], security: p[2] ?? false, arch: 'amd64' })),
            ...extra,
        },
        finished_at: now(),
    });
    await PackageUpdates.ingest(job);

    return job;
}

async function pkgFinish(machine: Machine, jobId: string, state = 'succeeded', result: Bag = {}, error: Bag | null = null): Promise<void> {
    const payload: Bag = { job_id: jobId, state };
    if (Object.keys(result).length > 0) payload.result = result;
    if (error !== null) payload.error = error;
    (await withHeaders({ 'X-Gateway-Secret': 'test-gateway-secret' }).postJson(`/api/gateway/machines/${machine.uid}/ingest`, { envelopes: [{ v: 1, kind: 'job_update', payload }] })).assertOk();
}

function pkgSent(): Bag[] {
    return Http.recorded()
        .map(([request]) => request)
        .filter((r) => r.url().endsWith('/commands'))
        .map((r) => (r.data().command as { job: Bag }).job);
}

function pkgUrl(workspace: Workspace, path: string): string {
    return workspace.url() + path;
}

async function pkgJob(machine: Machine, kind: string): Promise<DaemonJob> {
    const jobs = await DaemonJob.query().where('machine_id', machine.id).where('kind', kind).get();
    const job = jobs[jobs.length - 1];
    if (job === undefined) throw new Error(`No ${kind} job on ${machine.name}`);
    return job;
}

async function pkgTick(): Promise<void> {
    await PackageRollouts.make().tick();
}

const owner = async (workspace: Workspace): Promise<User> => (await workspace.owner())!;
const only = (row: Bag | null, keys: string[]) => Object.fromEntries(keys.map((k) => [k, row?.[k]]));
const names = async (machine: Machine) => (await MachinePackageUpdate.query().where('machine_id', machine.id).orderBy('name').pluck<string>('name')).map(String);

test('a check from a new daemon is kept in full, with held packages and the OS', async () => {
    const workspace = await pkgWorkspace();
    const machine = await pkgMachine(workspace, 'web-1');

    const jobId = (await actingAs(await owner(workspace)).postJson(pkgUrl(workspace, `/machines/${machine.id}/updates/check`))).assertAccepted().json('jobId') as string;
    await pkgFinish(machine, jobId, 'succeeded', {
        manager: 'apt',
        upgradable: [],
        security: [],
        reboot_required: true,
        applied: false,
        packages: [
            { name: 'openssl', installed: '3.0.13-0ubuntu3.4', candidate: '3.0.13-0ubuntu3.5', security: true, arch: 'amd64' },
            { name: 'curl', installed: '8.5.0-2ubuntu10.5', candidate: '8.5.0-2ubuntu10.6', security: false, arch: null },
            { name: '', candidate: 'x' },
        ],
        held: ['nginx', 'docker-ce'],
        os: { id: 'ubuntu', version_id: '24.04', pretty_name: 'Ubuntu 24.04.1 LTS' },
    });

    const fresh = (await machine.fresh())!;
    expect(fresh.updates_count).toBe(2);
    expect(fresh.security_updates_count).toBe(1);
    expect(fresh.reboot_required).toBe(true);
    expect(fresh.updates_complete).toBe(true);
    expect(fresh.updates_checked_at).not.toBeNull();
    expect(fresh.held_packages).toEqual(['docker-ce', 'nginx']);
    expect(fresh.os_release?.pretty_name).toBe('Ubuntu 24.04.1 LTS');
    const openssl = (await MachinePackageUpdate.query().where('name', 'openssl').first())!;
    expect(only(openssl.toArray() as Bag, ['installed', 'candidate', 'security', 'arch'])).toEqual({ installed: '3.0.13-0ubuntu3.4', candidate: '3.0.13-0ubuntu3.5', security: true, arch: 'amd64' });

    (await getJson(pkgUrl(workspace, `/machines/${machine.id}/updates`)))
        .assertOk()
        .assertJsonPath('packages.0.name', 'openssl')
        .assertJsonPath('held', ['docker-ce', 'nginx'])
        .assertJsonPath('rebootRequired', true);

    await pkgSnapshot(machine, { curl: ['8.5.0-2ubuntu10.5', '8.5.0-2ubuntu10.6'] });
    expect((await MachinePackageUpdate.query().where('machine_id', machine.id).pluck<string>('name')).map(String)).toEqual(['curl']);
    expect((await machine.fresh())!.security_updates_count).toBe(0);
});

test('an older daemon’s lines are parsed, and the list is marked as maybe incomplete', async () => {
    const workspace = await pkgWorkspace();
    const machine = await pkgMachine(workspace, 'web-1', { daemon_version: 'v0.1.1-pre.20' });
    const line = 'openssl/noble-updates,noble-security 3.0.13-0ubuntu3.5 amd64 [upgradable from: 3.0.13-0ubuntu3.4]';
    const job = await DaemonJob.query().create({
        id: crypto.randomUUID(),
        machine_id: machine.id,
        kind: 'package_updates',
        state: 'running',
        log: [],
        command: { job: { type: 'package_updates', apply: false, security_only: false } },
    });

    await pkgFinish(machine, job.id, 'succeeded', {
        manager: 'apt',
        upgradable: [line, 'curl/noble-updates 8.5.0-2ubuntu10.6 amd64 [upgradable from: 8.5.0-2ubuntu10.5]'],
        security: [line],
        reboot_required: false,
        applied: false,
    });

    const fresh = (await machine.fresh())!;
    expect(fresh.updates_count).toBe(2);
    expect(fresh.security_updates_count).toBe(1);
    expect(fresh.updates_complete).toBe(false);
    const openssl = (await MachinePackageUpdate.query().where('name', 'openssl').first())!;
    expect(only(openssl.toArray() as Bag, ['installed', 'candidate', 'security', 'arch'])).toEqual({ installed: '3.0.13-0ubuntu3.4', candidate: '3.0.13-0ubuntu3.5', security: true, arch: 'amd64' });
});

test('installs mark what they installed as done, then a fresh check follows', async () => {
    const workspace = await pkgWorkspace();
    const machine = await pkgMachine(workspace, 'web-1');
    const snapshot: Record<string, [string, string, boolean?]> = {
        openssl: ['3.0.13-0ubuntu3.4', '3.0.13-0ubuntu3.5', true],
        curl: ['8.5.0-2ubuntu10.5', '8.5.0-2ubuntu10.6'],
        vim: ['2:9.1.0016-1ubuntu7.2', '2:9.1.0016-1ubuntu7.4'],
        libc6: ['2.39-0ubuntu8.3', '2.39-0ubuntu8.4', true],
    };
    await pkgSnapshot(machine, snapshot);

    (await actingAs(await owner(workspace)).postJson(pkgUrl(workspace, `/machines/${machine.id}/updates`), { security_only: false, packages: ['curl', 'libc6:amd64'] })).assertAccepted();
    await pkgFinish(machine, (await pkgJob(machine, 'package_install')).id, 'succeeded', { manager: 'apt', applied: true, reboot_required: true, upgradable: [], security: [] });
    expect(await names(machine)).toEqual(['openssl', 'vim']);
    expect((await machine.fresh())!.reboot_required).toBe(true);
    expect((await machine.fresh())!.updates_count).toBe(2);
    expect(pkgSent().at(-1)).toEqual({ type: 'package_updates', apply: false, security_only: false });

    await pkgSnapshot(machine, snapshot);
    const exact = await DaemonJob.query().create({
        id: crypto.randomUUID(),
        machine_id: machine.id,
        kind: 'package_install_versions',
        state: 'running',
        log: [],
        command: {
            job: {
                type: 'package_install_versions',
                packages: [
                    { name: 'openssl', version: '3.0.13-0ubuntu3.5' },
                    { name: 'vim', version: '2:9.1.0016-1ubuntu7.3' },
                ],
                allow_downgrade: false,
            },
        },
    });
    await pkgFinish(machine, exact.id, 'succeeded', {
        manager: 'apt',
        applied: true,
        installed: [
            { name: 'openssl', version: '3.0.13-0ubuntu3.5' },
            { name: 'vim', version: '2:9.1.0016-1ubuntu7.3' },
        ],
        reboot_required: false,
        packages: [],
        held: ['nginx'],
    });
    expect(await names(machine)).toEqual(['curl', 'libc6', 'vim']);
    expect(await MachinePackageUpdate.query().where('name', 'vim').value('installed')).toBe('2:9.1.0016-1ubuntu7.3');
    expect((await machine.fresh())!.held_packages).toEqual(['nginx']);
    expect((await machine.fresh())!.reboot_required).toBe(false);

    await pkgSnapshot(machine, snapshot);
    const security = await DaemonJob.query().create({
        id: crypto.randomUUID(),
        machine_id: machine.id,
        kind: 'package_updates',
        state: 'running',
        log: [],
        command: { job: { type: 'package_updates', apply: true, security_only: true } },
    });
    await pkgFinish(machine, security.id, 'succeeded', { manager: 'apt', applied: true, upgradable: [], security: [] });
    expect(await names(machine)).toEqual(['curl', 'vim']);

    const all = await DaemonJob.query().create({
        id: crypto.randomUUID(),
        machine_id: machine.id,
        kind: 'package_updates',
        state: 'running',
        log: [],
        command: { job: { type: 'package_updates', apply: true, security_only: false } },
    });
    await pkgFinish(machine, all.id, 'succeeded', { manager: 'apt', applied: true, upgradable: [], security: [] });
    expect(await names(machine)).toEqual([]);
    expect((await machine.fresh())!.updates_count).toBe(0);

    await pkgSnapshot(machine, snapshot);
    const failed = await DaemonJob.query().create({
        id: crypto.randomUUID(),
        machine_id: machine.id,
        kind: 'package_install',
        state: 'running',
        log: [],
        command: { job: { type: 'package_install', packages: ['curl'] } },
    });
    await pkgFinish(machine, failed.id, 'failed', {}, { message: 'dpkg was interrupted' });
    expect(await names(machine)).toHaveLength(4);
});

test('the daily check asks online machines not checked lately, a limited number at a time', async () => {
    const workspace = await pkgWorkspace();
    const never = await pkgMachine(workspace, 'never');
    const stale = await pkgMachine(workspace, 'stale', { updates_checked_at: now().subDay() });
    await pkgMachine(workspace, 'fresh', { updates_checked_at: now().subHours(2) });
    await pkgMachine(workspace, 'offline', { last_seen_at: now().subMinutes(5) });
    const busy = await pkgMachine(workspace, 'busy');
    await DaemonJob.query().create({
        id: crypto.randomUUID(),
        machine_id: busy.id,
        kind: 'package_install',
        state: 'running',
        log: [],
        command: { job: { type: 'package_install', packages: ['curl'] } },
        created_at: now().subHours(8),
    });
    const tried = await pkgMachine(workspace, 'tried');
    await DaemonJob.query().create({
        id: crypto.randomUUID(),
        machine_id: tried.id,
        kind: 'package_updates',
        state: 'failed',
        log: [],
        command: { job: { type: 'package_updates', apply: false } },
        created_at: now().subHour(),
    });

    await artisan('updates:check-due', { '--limit': 1 }).assertSuccessful();
    expect((await DaemonJob.query().where('kind', 'package_updates').where('state', 'queued').pluck<number>('machine_id')).map(Number)).toEqual([never.id]);

    await artisan('updates:check-due').assertSuccessful();
    expect(
        (await DaemonJob.query().where('kind', 'package_updates').where('state', 'queued').pluck<number>('machine_id')).map(Number).sort((a, b) => a - b),
    ).toEqual([never.id, stale.id]);
    for (const job of pkgSent()) expect(job).toEqual({ type: 'package_updates', apply: false, security_only: false });

    config({ 'daemon.commands_enabled': false });
    await stale.forceFill({ updates_checked_at: now().subDays(2) }).save();
    await DaemonJob.query().delete();
    await artisan('updates:check-due').assertSuccessful();
    expect(await DaemonJob.query().count()).toBe(0);
});

test('a rollout goes a batch at a time and finishes', async () => {
    const workspace = await pkgWorkspace();
    const machines: Machine[] = [];
    for (const name of ['web-1', 'web-2', 'web-3']) machines.push(await pkgMachine(workspace, name));
    for (const m of machines) await pkgSnapshot(m, { openssl: ['3.0.13-0ubuntu3.4', '3.0.13-0ubuntu3.5', true], curl: ['8.5.0-2ubuntu10.5', '8.5.0-2ubuntu10.6'] });

    (
        await actingAs(await owner(workspace)).postJson(pkgUrl(workspace, '/updates/rollouts'), {
            packages: [{ name: 'openssl' }, { name: 'nginx' }],
            mode: 'latest',
            batch_size: 2,
            stop_on_failure: true,
        })
    )
        .assertCreated()
        .assertJsonPath('rollout.state', 'running')
        .assertJsonPath('rollout.total', 3);

    const rollout = await PackageRollout.query().sole();
    expect(pkgSent()).toEqual([
        { type: 'package_install', packages: ['openssl'] },
        { type: 'package_install', packages: ['openssl'] },
    ]);
    expect(rollout.name).toBe('openssl and nginx');
    expect(await Activity.query().where('action', 'updates.rollout').value('meta')).toMatchObject({ machines: 3, packages: 2, batch: 2 });

    await pkgTick();
    expect(await DaemonJob.query().where('kind', 'package_install').count()).toBe(2);

    await pkgFinish(machines[0], (await pkgJob(machines[0], 'package_install')).id, 'succeeded', { manager: 'apt', applied: true, reboot_required: false });
    await pkgTick();
    expect(await DaemonJob.query().where('kind', 'package_install').count()).toBe(2);

    await pkgFinish(machines[1], (await pkgJob(machines[1], 'package_install')).id, 'succeeded', { manager: 'apt', applied: true, reboot_required: true });
    await pkgTick();
    expect((await DaemonJob.query().where('kind', 'package_install').pluck<number>('machine_id')).map(Number)).toContain(machines[2].id);

    await pkgFinish(machines[2], (await pkgJob(machines[2], 'package_install')).id, 'succeeded', { manager: 'apt', applied: true, reboot_required: false });
    await pkgTick();

    const detail = await PackageRollouts.detail((await rollout.fresh())!);
    expect(detail.state).toBe('done');
    expect(detail.finished).toBe(3);
    expect((detail.machines as Bag[]).map((m) => m.outcome)).toEqual(['Installed.', 'Installed. A restart is needed to finish.', 'Installed.']);
    expect(await DaemonJob.query().where('kind', 'reboot').exists()).toBe(false);
    expect(await Activity.query().where('action', 'updates.rollout_done').value('meta')).toMatchObject({ state: 'done', done: 3 });
});

test('a rollout runs nothing more once whoever started it can no longer manage machines', async () => {
    const workspace = await pkgWorkspace();
    const admin = await UserFactory.new().create();
    await workspace.members().attach(admin, { role: 'admin' });
    const machines: Machine[] = [];
    for (const name of ['web-1', 'web-2']) machines.push(await pkgMachine(workspace, name));
    for (const m of machines) await pkgSnapshot(m, { curl: ['8.5.0-2ubuntu10.5', '8.5.0-2ubuntu10.6'] });

    (await actingAs(admin).postJson(pkgUrl(workspace, '/updates/rollouts'), { packages: [{ name: 'curl' }], mode: 'latest', batch_size: 1 })).assertCreated();
    const rollout = await PackageRollout.query().sole();
    await workspace.members().updateExistingPivot(admin.id, { role: 'viewer' });

    await pkgFinish(machines[0], (await pkgJob(machines[0], 'package_install')).id, 'succeeded', { manager: 'apt', applied: true, reboot_required: false });
    await pkgTick();

    expect(await DaemonJob.query().where('kind', 'package_install').where('machine_id', machines[1].id).exists()).toBe(false);
    expect(await rollout.targets().where('machine_id', machines[1].id).value('outcome')).toContain('can’t manage machines any more');
});

test('a rollout stops at a failure, and skips machines that are offline or too old', async () => {
    const workspace = await pkgWorkspace();
    const offline = await pkgMachine(workspace, 'a-offline', { last_seen_at: now().subMinutes(10) });
    const old = await pkgMachine(workspace, 'b-old', { daemon_version: 'v0.1.1-pre.25' });
    const first = await pkgMachine(workspace, 'c-first');
    const last = await pkgMachine(workspace, 'd-last');
    for (const m of [offline, old, first, last]) await pkgSnapshot(m, { openssl: ['3.0.13-0ubuntu3.4', '3.0.13-0ubuntu3.5', true] });

    (
        await actingAs(await owner(workspace)).postJson(pkgUrl(workspace, '/updates/rollouts'), {
            packages: [{ name: 'openssl', version: '3.0.13-0ubuntu3.5' }],
            mode: 'exact',
            batch_size: 1,
        })
    ).assertCreated();

    const rollout = await PackageRollout.query().sole();
    expect(pkgSent()).toEqual([{ type: 'package_install_versions', packages: [{ name: 'openssl', version: '3.0.13-0ubuntu3.5' }], allow_downgrade: false }]);
    const states = Object.fromEntries((await rollout.targets().get()).map((t) => [t.machine_id, t.state]));
    expect(states).toEqual({ [offline.id]: 'skipped', [old.id]: 'skipped', [first.id]: 'running', [last.id]: 'pending' });
    expect(await rollout.targets().where('machine_id', old.id).value('outcome')).toContain('Daemon too old for exact versions');
    expect(await rollout.targets().where('machine_id', offline.id).value('outcome')).toContain('offline');

    await pkgFinish(first, (await pkgJob(first, 'package_install_versions')).id, 'failed', {}, { message: 'E: Version 3.0.13-0ubuntu3.5 for openssl was not found' });
    await pkgTick();

    const fresh = (await rollout.fresh())!;
    expect(fresh.state).toBe('failed');
    expect(await rollout.targets().where('machine_id', first.id).value('outcome')).toBe('The install didn’t finish: E: Version 3.0.13-0ubuntu3.5 for openssl was not found.');
    const lastTarget = (await rollout.targets().where('machine_id', last.id).first())!;
    expect({ state: lastTarget.state, outcome: lastTarget.outcome }).toEqual({ state: 'skipped', outcome: 'Not started: the rollout stopped after c-first failed.' });
    expect(await DaemonJob.query().where('machine_id', last.id).where('kind', 'package_install_versions').exists()).toBe(false);
});

test('a rollout restarts machines that need it, holding their alerts', async () => {
    const workspace = await pkgWorkspace();
    const machine = await pkgMachine(workspace, 'web-1');
    await pkgSnapshot(machine, { 'linux-image-generic': ['6.8.0-45.45', '6.8.0-47.47', true] });

    (await actingAs(await owner(workspace)).postJson(pkgUrl(workspace, '/updates/rollouts'), { all: true, mode: 'latest', reboot: 'if_required' })).assertCreated();
    expect(pkgSent()).toEqual([{ type: 'package_updates', apply: true, security_only: false }]);

    await pkgFinish(machine, (await pkgJob(machine, 'package_updates')).id, 'succeeded', { manager: 'apt', applied: true, reboot_required: true });
    await pkgTick();
    const reboot = await pkgJob(machine, 'reboot');
    expect((await machine.fresh())!.inMaintenance()).toBe(true);
    expect((await PackageRollout.query().sole()).state).toBe('running');
    expect(await Activity.query().where('action', 'machine.reboot').exists()).toBe(true);

    travel(2).minutes();
    await machine.forceFill({ connected_at: now(), last_seen_at: now() }).save();
    await pkgTick();

    const rollout = await PackageRollout.query().sole();
    expect(rollout.state).toBe('done');
    expect(await rollout.targets().value('outcome')).toBe('Installed, and back after a restart.');
    expect(await rollout.targets().value('reboot_job_id')).toBe(reboot.id);
});

test('cancelling stops further batches; what’s running finishes without a restart', async () => {
    const workspace = await pkgWorkspace();
    const one = await pkgMachine(workspace, 'web-1');
    const two = await pkgMachine(workspace, 'web-2');
    for (const m of [one, two]) await pkgSnapshot(m, { curl: ['8.5.0-2ubuntu10.5', '8.5.0-2ubuntu10.6'] });

    (
        await actingAs(await owner(workspace)).postJson(pkgUrl(workspace, '/updates/rollouts'), {
            packages: [{ name: 'curl' }],
            mode: 'latest',
            batch_size: 1,
            reboot: 'if_required',
        })
    ).assertCreated();
    const rollout = await PackageRollout.query().sole();

    (await deleteJson(pkgUrl(workspace, `/updates/rollouts/${rollout.id}`))).assertOk().assertJsonPath('rollout.state', 'cancelled');
    expect(await rollout.targets().where('machine_id', two.id).value('state')).toBe('skipped');
    expect(await Activity.query().where('action', 'updates.rollout_cancel').exists()).toBe(true);

    await pkgFinish(one, (await pkgJob(one, 'package_install')).id, 'succeeded', { manager: 'apt', applied: true, reboot_required: true });
    await pkgTick();
    const target = (await rollout.targets().where('machine_id', one.id).first())!;
    expect({ state: target.state, outcome: target.outcome }).toEqual({ state: 'done', outcome: 'Installed. Not restarted, as the rollout was cancelled.' });
    expect(await DaemonJob.query().where('kind', 'reboot').exists()).toBe(false);
    expect(await DaemonJob.query().where('machine_id', two.id).where('kind', 'package_install').exists()).toBe(false);
    expect((await rollout.fresh())!.state).toBe('cancelled');

    (await deleteJson(pkgUrl(workspace, `/updates/rollouts/${rollout.id}`))).assertStatus(409);
});

test('a rollout planned for later waits for its time', async () => {
    const workspace = await pkgWorkspace();
    const machine = await pkgMachine(workspace, 'web-1');
    await pkgSnapshot(machine, { curl: ['8.5.0-2ubuntu10.5', '8.5.0-2ubuntu10.6'] });

    (
        await actingAs(await owner(workspace)).postJson(pkgUrl(workspace, '/updates/rollouts'), {
            packages: [{ name: 'curl' }],
            mode: 'latest',
            scheduled_for: now().addHours(3).toIso8601String(),
        })
    )
        .assertCreated()
        .assertJsonPath('rollout.state', 'pending');
    await pkgTick();
    expect(pkgSent()).toEqual([]);

    travel(3).hours();
    await machine.forceFill({ last_seen_at: now() }).save();
    await pkgTick();
    expect(pkgSent()).toEqual([{ type: 'package_install', packages: ['curl'] }]);
});

test('exact versions must be offered on every machine chosen', async () => {
    const workspace = await pkgWorkspace();
    const noble = await pkgMachine(workspace, 'noble-1');
    const jammy = await pkgMachine(workspace, 'jammy-1', { os_release: { id: 'ubuntu', version_id: '22.04', pretty_name: 'Ubuntu 22.04.5 LTS' } });
    const current = await pkgMachine(workspace, 'noble-2');
    await pkgSnapshot(noble, { openssl: ['3.0.13-0ubuntu3.4', '3.0.13-0ubuntu3.5', true] });
    await pkgSnapshot(jammy, { openssl: ['3.0.2-0ubuntu1.17', '3.0.2-0ubuntu1.18', true] });
    await pkgSnapshot(current, { openssl: ['3.0.13-0ubuntu3.5', '3.0.13-0ubuntu3.6', true] });
    const url = pkgUrl(workspace, '/updates/rollouts');

    (
        await actingAs(await owner(workspace)).postJson(url, {
            packages: [{ name: 'openssl', version: '3.0.13-0ubuntu3.5' }],
            mode: 'exact',
            machines: [noble.id, jammy.id, current.id],
        })
    )
        .assertUnprocessable()
        .assertJsonValidationErrors({ packages: 'openssl 3.0.13-0ubuntu3.5 isn’t offered on jammy-1.' });

    (await postJson(url, { packages: [{ name: 'openssl' }], mode: 'exact', machines: [noble.id] })).assertJsonValidationErrors({ packages: 'Pick a version for openssl.' });
    (await postJson(url, { packages: [{ name: 'openssl', version: '--force' }], mode: 'exact' })).assertJsonValidationErrors('packages.0.version');
    (await postJson(url, { packages: [{ name: 'openssl' }], mode: 'latest', machines: [(await MachineFactory.new().create()).id] })).assertJsonValidationErrors('machines');
    expect(await PackageRollout.query().count()).toBe(0);

    (await postJson(url, { packages: [{ name: 'openssl', version: '3.0.13-0ubuntu3.5' }], mode: 'exact', machines: [noble.id, current.id] })).assertCreated();
    const outcomes = Object.fromEntries((await (await PackageRollout.query().sole()).targets().get()).map((t) => [t.machine_id, t.outcome]));
    expect(outcomes).toEqual({ [noble.id]: null, [current.id]: 'Already on these versions.' });
});

test('holding packages needs a manager and a daemon that can, and keeps what the daemon reports', async () => {
    const workspace = await pkgWorkspace();
    const fresh = await pkgMachine(workspace, 'web-1');
    const old = await pkgMachine(workspace, 'web-2', { daemon_version: 'v0.1.1-pre.25' });
    const url = pkgUrl(workspace, '/updates/holds');
    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: 'viewer' });

    (await actingAs(viewer).postJson(url, { packages: ['nginx'], machines: [fresh.id], hold: true })).assertForbidden();
    (await actingAs(await owner(workspace)).postJson(url, { packages: ['nginx'], machines: [old.id], hold: true }))
        .assertStatus(409)
        .assertJsonPath('skipped.0.reason', 'Its daemon is too old to hold packages. Update it first with “sudo serverosd update”.');
    (await postJson(url, { packages: ['-y'], machines: [fresh.id], hold: true })).assertJsonValidationErrors('packages.0');

    (await postJson(url, { packages: ['nginx', 'docker-ce'], machines: [fresh.id, old.id], hold: true }))
        .assertAccepted()
        .assertJsonCount(1, 'queued')
        .assertJsonPath('skipped.0.machine', 'web-2');
    expect(pkgSent()).toEqual([{ type: 'package_hold', packages: ['nginx', 'docker-ce'], hold: true }]);
    expect(await Activity.query().where('action', 'updates.hold').value('meta')).toMatchObject({ packages: 2, machines: 1 });

    await pkgFinish(fresh, (await pkgJob(fresh, 'package_hold')).id, 'succeeded', { manager: 'apt', held: ['nginx', 'docker-ce'] });
    expect((await fresh.fresh())!.held_packages).toEqual(['docker-ce', 'nginx']);

    (await postJson(url, { packages: ['nginx'], machines: [fresh.id], hold: false })).assertAccepted();
    const job = await pkgJob(fresh, 'package_hold');
    await pkgFinish(fresh, job.id, 'failed', {}, { message: 'dnf versionlock plugin is not installed' });
    (await getJson(pkgUrl(workspace, `/machines/${fresh.id}/updates/${job.id}`))).assertOk().assertJsonPath('error.message', 'dnf versionlock plugin is not installed');
    expect((await fresh.fresh())!.held_packages).toEqual(['docker-ce', 'nginx']);
});

test('the Updates page shows every machine’s updates, and viewers can only look', async () => {
    const workspace = await pkgWorkspace();
    const one = await pkgMachine(workspace, 'web-1', { updates_checked_at: now().subHours(2) });
    const two = await pkgMachine(workspace, 'web-2', { os_release: { id: 'ubuntu', version_id: '22.04', pretty_name: 'Ubuntu 22.04.5 LTS' } });
    await pkgSnapshot(one, { openssl: ['3.0.13-0ubuntu3.4', '3.0.13-0ubuntu3.5', true], curl: ['8.5.0-2ubuntu10.5', '8.5.0-2ubuntu10.6'] }, { held: ['nginx'] });
    await pkgSnapshot(two, { openssl: ['3.0.2-0ubuntu1.17', '3.0.2-0ubuntu1.18', true] });
    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: 'viewer' });

    (await actingAs(viewer).get(pkgUrl(workspace, '/updates')))
        .assertOk()
        .assertInertia((page) =>
            page
                .component('workspace/Updates')
                .where('summary.updates', 3)
                .where('summary.security', 2)
                .where('summary.machines', 2)
                .where('packages.0.name', 'openssl')
                .where('packages.0.security', true)
                .has('packages.0.versions', 2)
                .where('packages.0.versions.0.machineIds', [one.id])
                .where('packages.1.name', 'curl')
                .where('packages.2.name', 'nginx')
                .where('packages.2.heldOn', [one.id])
                .where('machines.0.name', 'web-1')
                .where('machines.0.os', 'Ubuntu 24.04.1 LTS')
                .where('machines.0.updates', 2)
                .where('machines.0.held', ['nginx'])
                .where('workspaceAccess.permissions', (permissions: unknown) => !Object.values(permissions as object).includes('manage-machines')),
        );

    (await postJson(pkgUrl(workspace, '/updates/check'))).assertForbidden();
    (await postJson(pkgUrl(workspace, '/updates/rollouts'), { packages: [{ name: 'curl' }], mode: 'latest' })).assertForbidden();
    (await getJson(pkgUrl(workspace, '/machines/' + one.id + '/updates'))).assertOk().assertJsonCount(2, 'packages');

    (await actingAs(await owner(workspace)).postJson(pkgUrl(workspace, '/updates/check'))).assertAccepted().assertJsonPath('queued', 2);
    expect(await Activity.query().where('action', 'updates.check_all').value('meta')).toMatchObject({ machines: 2 });

    const other = await PackageRollout.query().create({ workspace_id: (await WorkspaceFactory.new().create()).id, name: 'x', packages: [], mode: 'latest' });
    (await getJson(pkgUrl(workspace, `/updates/rollouts/${other.id}`))).assertNotFound();
});

test('the Updates page says which CVEs each package fixes, which need a restart, and follows the current rollout', async () => {
    const workspace = await pkgWorkspace();
    const one = await pkgMachine(workspace, 'web-1', { updates_checked_at: now().subMinutes(12) });
    const two = await pkgMachine(workspace, 'web-2', { updates_checked_at: now().subMinutes(12) });
    await pkgSnapshot(one, {
        openssl: ['3.0.13-0ubuntu3.4', '3.0.13-0ubuntu3.5', true],
        'linux-image-generic': ['6.8.0-49.49', '6.8.0-51.52', true],
        curl: ['8.5.0-2ubuntu10.4', '8.5.0-2ubuntu10.6', true],
    });
    await pkgSnapshot(two, { openssl: ['3.0.13-0ubuntu3.3', '3.0.13-0ubuntu3.5', true] });
    const exploited = await Vulnerability.query().create({ cve: 'CVE-2026-0001', severity: 'critical', cvss: 9.8, epss: 0.6, exploited: true });
    const other = await Vulnerability.query().create({ cve: 'CVE-2026-0002', severity: 'critical', cvss: 9.1 });
    const kernel = await Vulnerability.query().create({ cve: 'CVE-2026-0003', severity: 'high', cvss: 7.8 });
    const fixed = await Vulnerability.query().create({ cve: 'CVE-2026-0004', severity: 'medium' });
    for (const [machine, vulnerability] of [
        [one, exploited],
        [two, exploited],
        [one, other],
    ] as const) {
        await MachineVulnerability.query().create({ machine_id: machine.id, vulnerability_id: vulnerability.id, source: 'openssl', packages: ['openssl', 'libssl3t64'], detected_at: now() });
    }
    await MachineVulnerability.query().create({ machine_id: one.id, vulnerability_id: kernel.id, source: 'linux', packages: ['linux-image-generic'], detected_at: now() });
    await MachineVulnerability.query().create({ machine_id: one.id, vulnerability_id: fixed.id, source: 'curl', packages: ['curl'], detected_at: now(), resolved_at: now() });
    const rollout = await PackageRollout.query().create({ workspace_id: workspace.id, name: 'Nightly security', packages: [{ name: 'openssl', version: null }], mode: 'latest', state: 'running' });
    await rollout.targets().create({ machine_id: one.id, position: 0, state: 'done', installed: [{ name: 'openssl', version: null }] });
    await rollout.targets().create({ machine_id: two.id, position: 1, state: 'running' });
    await PackageRollout.query().create({ workspace_id: workspace.id, name: 'Later', packages: [], mode: 'latest', state: 'done' });

    (await actingAs(await owner(workspace)).get(pkgUrl(workspace, '/updates')))
        .assertOk()
        .assertInertia((page) =>
            page
                .component('workspace/Updates')
                .where('packages.0.name', 'openssl')
                .where('packages.0.fixes.severity', 'critical')
                .where('packages.0.fixes.count', 2)
                .where('packages.0.fixes.exploited', 1)
                .where('packages.0.fixes.cves.0.cve', 'CVE-2026-0001')
                .where('packages.0.fixes.cves.0.url', 'https://nvd.nist.gov/vuln/detail/CVE-2026-0001')
                .where('packages.0.on', [
                    { id: one.id, installed: '3.0.13-0ubuntu3.4', candidate: '3.0.13-0ubuntu3.5' },
                    { id: two.id, installed: '3.0.13-0ubuntu3.3', candidate: '3.0.13-0ubuntu3.5' },
                ])
                .where('packages.0.restartAfterInstall', false)
                .where('packages.1.name', 'linux-image-generic')
                .where('packages.1.restartAfterInstall', true)
                .where('packages.1.fixes.severity', 'high')
                .where('packages.2.name', 'curl')
                .where('packages.2.fixes', null)
                .where('security.updates', 4)
                .where('security.packages', 3)
                .where('security.cves', 3)
                .where('security.exploited', 1)
                .where('security.levels.critical', { cves: 2, exploited: 1, packages: ['openssl'] })
                .where('security.levels.high', { cves: 1, exploited: 0, packages: ['linux-image-generic'] })
                .where('security.levels.medium.cves', 0)
                .where('summary.held', 0)
                .where('rollout.name', 'Nightly security')
                .where('rollout.machines.0.state', 'done')
                .where('rollout.machines.1.state', 'running'),
        );
});

test('machines without a daemon still show on the Updates page, but nothing is sent to them', async () => {
    const workspace = await pkgWorkspace();
    const demo = await MachineFactory.new().for(workspace).create({ name: 'demo-1' });
    await MachinePackageUpdate.query().create({ machine_id: demo.id, name: 'openssl', installed: '1', candidate: '2', security: true });

    (await actingAs(await owner(workspace)).get(pkgUrl(workspace, '/updates'))).assertInertia((page) =>
        page.where('machines.0.name', 'demo-1').where('machines.0.connection', 'demo').where('packages.0.name', 'openssl').where('summary.updates', 1),
    );

    (await postJson(pkgUrl(workspace, '/updates/check'))).assertStatus(409);
});

test('a package listed once per architecture is one update to review, pick and count', async () => {
    const workspace = await pkgWorkspace();
    const machine = await pkgMachine(workspace, 'desk', { daemon_version: 'v9.9.9' });
    const row = (name: string, arch: string, security = false) => ({ name, installed: '1.5.34~rc1', candidate: '1.5.34~rc2-1ubuntu0.1', security, arch });
    const result = {
        manager: 'apt',
        upgradable: [],
        security: [],
        reboot_required: false,
        applied: false,
        held: [],
        packages: [
            row('ibus-gtk3', 'amd64'),
            row('ibus-gtk3', 'i386'),
            // The same line twice from the daemon is still one row.
            row('ibus-gtk3', 'amd64'),
            row('libc6', 'amd64'),
            row('libc6', 'i386', true),
            row('tzdata', 'all'),
        ],
    };

    const jobId = (await actingAs(await owner(workspace)).postJson(pkgUrl(workspace, `/machines/${machine.id}/updates/check`))).assertAccepted().json('jobId') as string;
    await pkgFinish(machine, jobId, 'succeeded', result);
    // Ingesting the same check again replaces the list instead of adding to it.
    await PackageUpdates.ingest((await DaemonJob.query().findOrFail(jobId))!, false);

    expect(
        (await MachinePackageUpdate.query().where('machine_id', machine.id).orderBy('name').orderBy('arch').get()).map((p) => `${p.name}:${p.arch}`),
    ).toEqual(['ibus-gtk3:amd64', 'ibus-gtk3:i386', 'libc6:amd64', 'libc6:i386', 'tzdata:all']);

    const fresh = (await machine.fresh())!;
    expect(fresh.updates_count).toBe(3);
    expect(fresh.security_updates_count).toBe(1);

    const expected = [
        { name: 'libc6', security: true, archs: ['amd64', 'i386'] },
        { name: 'ibus-gtk3', security: false, archs: ['amd64', 'i386'] },
        { name: 'tzdata', security: false, archs: ['all'] },
    ];
    const shape = (packages: Bag[]) => packages.map((p) => ({ name: p.name, security: p.security, archs: p.archs }));

    // What the dialog shows first, from the last check.
    expect(shape((await getJson(pkgUrl(workspace, `/machines/${machine.id}/updates`))).assertOk().json('packages') as Bag[])).toEqual(expected);

    // What the dialog shows once its own check finishes, in the daemon's order.
    const report = (await getJson(pkgUrl(workspace, `/machines/${machine.id}/updates/${jobId}`))).assertOk().json('report.packages') as Bag[];
    expect(report.map((p) => p.name)).toEqual(['ibus-gtk3', 'libc6', 'tzdata']);
    expect(report.find((p) => p.name === 'libc6')!.security).toBe(true);

    // The machine's Updates tab.
    (await get(pkgUrl(workspace, `/machines/${machine.id}/system-updates`)))
        .assertOk()
        .assertInertia((page) =>
            page
                .where('overview.updates.count', 3)
                .where('overview.updates.packages', (packages: unknown) => JSON.stringify(shape(Object.values(packages as object) as Bag[])) === JSON.stringify(expected))
                .etc(),
        );

    // The fleet page and its summary count each package once per machine.
    (await get(pkgUrl(workspace, '/updates')))
        .assertOk()
        .assertInertia((page) => page.where('summary.updates', 3).where('summary.security', 1).etc());

    // Picking one installs it by name, and every architecture of it is done.
    (await postJson(pkgUrl(workspace, `/machines/${machine.id}/updates`), { security_only: false, packages: ['ibus-gtk3'] })).assertAccepted();
    expect(pkgSent()).toContainEqual({ type: 'package_install', packages: ['ibus-gtk3'] });
    await pkgFinish(machine, (await pkgJob(machine, 'package_install')).id, 'succeeded', { manager: 'apt', applied: true, reboot_required: false, packages: [], held: [] });
    expect(await MachinePackageUpdate.query().where('machine_id', machine.id).where('name', 'ibus-gtk3').exists()).toBe(false);
    expect((await machine.fresh())!.updates_count).toBe(2);
});
