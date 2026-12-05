/** tests/Feature/StaleServicesTest.php */
import crypto from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { expect, test } from 'vitest';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config } from '@tests/harness';
import { Http } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { MachineView } from '@/server/mcp/tools/Machine/MachineView';
import { Activity } from '@/server/models/Activity';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { PackageUpdates } from '@/server/support/Machines/PackageUpdates';
import { StaleServices } from '@/server/support/Machines/StaleServices';

type Bag = Record<string, unknown>;

async function staleMachine(): Promise<[Workspace, Machine, string, User]> {
    config({ 'daemon.commands_enabled': true, 'daemon.gateway_internal_url': 'http://127.0.0.1:8090', 'daemon.gateway_secret': 'test-gateway-secret' });
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202) });

    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create();
    await machine.forceFill({ uid: crypto.randomUUID(), last_seen_at: now() }).save();

    return [workspace, machine, `${workspace.url()}/machines/${machine.id}`, (await workspace.owner())!];
}

async function finishedCheck(machine: Machine, restarts: Bag, rebootFile = true): Promise<DaemonJob> {
    return DaemonJob.query().create({
        id: crypto.randomUUID(),
        machine_id: machine.id,
        kind: 'package_updates',
        state: 'succeeded',
        command: { job: { type: 'package_updates', apply: false, security_only: false } },
        result: { manager: 'apt', packages: [], reboot_required: rebootFile, applied: false, restarts },
        finished_at: now(),
    });
}

/** What the daemon reports after an openssl and libc update. */
function afterLibcUpdate(): Bag {
    return {
        services: [
            { unit: 'nginx.service', processes: 9, files: ['/usr/lib/x86_64-linux-gnu/libssl.so.3'], disruptive: false },
            { unit: 'cron.service', processes: 1, files: ['/usr/lib/x86_64-linux-gnu/libc.so.6'], disruptive: false },
            { unit: 'docker.service', processes: 1, files: ['/usr/lib/x86_64-linux-gnu/libc.so.6'], disruptive: true },
            { unit: 'evil;rm -rf.service', processes: 1, files: [], disruptive: false },
        ],
        systemd: true,
        reboot: [],
        later: ['dbus.service', 'systemd-logind.service'],
        kernel: '6.8.0-48-generic',
        newest_kernel: null,
    };
}

const commandJob = (r: { url(): string; data(): Bag }) => ((r.data().command as { job?: Bag } | undefined)?.job ?? {}) as Bag;

test('a libc update asks for service restarts, not a reboot, when the daemon says which', async () => {
    const [workspace, machine, url, owner] = await staleMachine();

    await PackageUpdates.ingest(await finishedCheck(machine, afterLibcUpdate()));
    await machine.refresh();

    expect(machine.reboot_required).toBe(true);
    expect(machine.needsReboot()).toBe(false);
    expect(machine.restarts!.services.map((s) => s.unit)).toEqual(['nginx.service', 'cron.service', 'docker.service']);
    expect(machine.restarts!.later).toEqual(['dbus.service', 'systemd-logind.service']);

    (await actingAs(owner).getJson(`${url}/updates`))
        .assertOk()
        .assertJsonPath('rebootRequired', false)
        .assertJsonPath('restarts.services.0.unit', 'nginx.service')
        .assertJsonPath('restarts.systemd', true);

    (await actingAs(owner).get(workspace.url() + '/updates'))
        .assertOk()
        .assertInertia((page) => page.where('summary.rebootRequired', 0).where('summary.restartNeeded', 1).where('machines.0.staleServices', 3));
    // nginx, cron and systemd: Docker waits until it's asked for by name.
});

test('a newer kernel still needs a reboot, and an older daemon keeps its own answer', async () => {
    const [workspace, machine] = await staleMachine();

    await PackageUpdates.ingest(
        await finishedCheck(machine, {
            services: [],
            systemd: false,
            later: [],
            reboot: [{ kind: 'kernel', detail: '6.8.0-48-generic is installed, 6.8.0-45-generic is running' }],
            kernel: '6.8.0-45-generic',
            newest_kernel: '6.8.0-48-generic',
        }),
    );
    await machine.refresh();
    expect(machine.needsReboot()).toBe(true);
    expect(machine.restarts!.newestKernel).toBe('6.8.0-48-generic');

    const old = await MachineFactory.new().for(workspace).create({ reboot_required: true });
    expect(old.needsReboot()).toBe(true);
    expect(old.restarts ?? null).toBeNull();
});

test('restarting sends the stale services, leaves Docker out unless named, and records it', async () => {
    const [, machine, url, owner] = await staleMachine();
    await PackageUpdates.ingest(await finishedCheck(machine, afterLibcUpdate()));

    const jobId = (await actingAs(owner).postJson(`${url}/updates/restart`)).assertAccepted().json('jobId') as string;
    Http.assertSent(
        (r) => r.url().endsWith('/commands') && isDeepStrictEqual(commandJob(r), { type: 'restart_stale', units: ['nginx.service', 'cron.service'], systemd: true }),
    );
    expect((await Activity.query().where('action', 'machine.restart_services').sole()).meta).toMatchObject({ services: ['nginx', 'cron'] });

    (await actingAs(owner).postJson(`${url}/updates/restart`, { include: ['docker.service'] })).assertAccepted();
    Http.assertSent((r) => r.url().endsWith('/commands') && isDeepStrictEqual(commandJob(r).units ?? null, ['nginx.service', 'cron.service', 'docker.service']));

    await DaemonJob.query()
        .whereKey(jobId)
        .update({
            state: 'succeeded',
            result: JSON.stringify({
                restarted: [
                    { unit: 'systemd', ok: true, skipped: false, message: null },
                    { unit: 'nginx.service', ok: true, skipped: false, message: null },
                    { unit: 'cron.service', ok: false, skipped: false, message: 'restarted but isn’t running: failed' },
                ],
                restarts: { services: [{ unit: 'cron.service', processes: 1, files: [], disruptive: false }], systemd: false, reboot: [], later: [] },
            }),
        });
    (await actingAs(owner).getJson(`${url}/updates/${jobId}`))
        .assertOk()
        .assertJsonPath('restarts.failed', [{ unit: 'cron.service', message: 'restarted but isn’t running: failed' }])
        .assertJsonPath('restarts.after.services.0.unit', 'cron.service');

    await StaleServices.ingest((await DaemonJob.query().findOrFail(jobId))!);
    await machine.refresh();
    expect(machine.restarts!.services.map((s) => s.unit)).toEqual(['cron.service']);
    expect(machine.restarts!.systemd).toBe(false);
});

test('nothing to restart, an older daemon or a viewer gets no restart', async () => {
    const [workspace, machine, url, owner] = await staleMachine();

    (await actingAs(owner).postJson(`${url}/updates/restart`)).assertStatus(409);

    await PackageUpdates.ingest(await finishedCheck(machine, { services: [], systemd: false, reboot: [], later: ['dbus.service'] }));
    (await actingAs(owner).postJson(`${url}/updates/restart`)).assertStatus(409);

    await PackageUpdates.ingest(await finishedCheck(machine, afterLibcUpdate()));
    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: 'viewer' });
    (await actingAs(viewer).postJson(`${url}/updates/restart`)).assertForbidden();

    (await actingAs(owner).postJson(`${url}/updates/restart`, { include: ['--force; reboot'] })).assertUnprocessable();
    Http.assertNotSent((r) => (commandJob(r).type ?? null) === 'restart_stale');
});

test('a report from an older daemon drops the kept list, so a reboot it asks for shows', async () => {
    const [, machine] = await staleMachine();

    await PackageUpdates.ingest(await finishedCheck(machine, afterLibcUpdate()));
    await machine.refresh();
    expect(machine.needsReboot()).toBe(false);

    // The daemon was rolled back: its report has reboot_required and no restarts.
    const job = await finishedCheck(machine, {});
    await job.forceFill({ result: { manager: 'apt', packages: [], reboot_required: true, applied: false } }).save();
    await PackageUpdates.ingest(job);

    await machine.refresh();
    expect(machine.restarts ?? null).toBeNull();
    expect(machine.needsReboot()).toBe(true);
    expect(StaleServices.count(machine)).toBe(0);
});

test('a restart that failed part way still keeps what the daemon found afterwards', async () => {
    const [, machine, url, owner] = await staleMachine();
    await PackageUpdates.ingest(await finishedCheck(machine, afterLibcUpdate()));

    const jobId = (await actingAs(owner).postJson(`${url}/updates/restart`)).assertAccepted().json('jobId') as string;
    await DaemonJob.query()
        .whereKey(jobId)
        .update({
            state: 'failed',
            result: JSON.stringify({
                restarted: [{ unit: 'cron.service', ok: false, skipped: false, message: 'failed' }],
                restarts: { services: [{ unit: 'cron.service', processes: 1, files: [], disruptive: false }], systemd: false, reboot: [], later: [] },
            }),
        });

    await StaleServices.ingest((await DaemonJob.query().findOrFail(jobId))!);
    await machine.refresh();
    expect(machine.restarts!.services.map((s) => s.unit)).toEqual(['cron.service']);
});

test('the MCP report of a check agrees with the machine: no reboot after a libc update', async () => {
    const [, machine] = await staleMachine();
    const job = await finishedCheck(machine, afterLibcUpdate());

    expect((MachineView.updatesJob(machine, job).report as Bag).rebootRequired).toBe(false);
});
