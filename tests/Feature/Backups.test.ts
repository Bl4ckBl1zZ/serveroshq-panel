/** tests/Feature/BackupsTest.php */
import crypto from 'node:crypto';
import { expect, test } from 'vitest';
import { MoveMachines } from '@/server/actions/Machines/MoveMachines';
import { db } from '@/server/db';
import { addFailedAfterSnapshotToBackups } from '@/server/db/migrations/2027_01_07_000300_add_failed_after_snapshot_to_backups';
import { dropColumns } from '@/server/db/migrations/alter';
import { CURLOPT_RESOLVE, Http, type FakeValue, type HttpOptions, type Request as ClientRequest } from '@/server/httpClient';
import { Cache } from '@/server/laravel/cache';
import { now } from '@/server/laravel/clock';
import { app } from '@/server/laravel/container';
import { setLocale } from '@/server/laravel/translator';
import { Activity } from '@/server/models/Activity';
import { Backup } from '@/server/models/Backup';
import { BackupDestination } from '@/server/models/BackupDestination';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { ActivityLine } from '@/server/support/Activity/ActivityLine';
import { BackupRunner } from '@/server/support/Backups/BackupRunner';
import { S3Probe } from '@/server/support/Backups/S3Probe';
import { HostResolver } from '@/server/support/Monitors/HostResolver';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { artisan } from '@/server/console/kernel';
import { actingAs, config, matchArray, mcpCall, mcpKey, pestTest, postJson, travel } from '@tests/harness';

type Row = Record<string, unknown>;

const owner = async (workspace: Workspace): Promise<User> => (await workspace.related<User>('owner'))!;

async function backupWorkspace(storage: FakeValue | null = null): Promise<[Workspace, Machine, string]> {
    config({ 'daemon.commands_enabled': true, 'daemon.gateway_internal_url': 'http://127.0.0.1:8090', 'daemon.gateway_secret': 'test-gateway-secret' });
    Http.fake({
        '127.0.0.1:8090/*': Http.response({ queued: true }, 202),
        '*': storage ?? Http.response('', 200),
    });
    app.instance(
        HostResolver.KEY,
        new (class extends HostResolver {
            protected override async addresses(host: string): Promise<string[]> {
                return [host.includes('internal') ? '10.0.0.5' : '52.95.150.10'];
            }
        })(),
    );

    const workspace = await WorkspaceFactory.new().create();
    const machine = await onlineMachine(workspace, 'game-box', [
        { key: 'docker:mc', name: 'serveros-mc-mc-1', kind: 'game_server', ports: [25565], details: { managed: 'true' } },
        { key: 'systemd:nginx.service', name: 'nginx', kind: 'web_server', ports: [80], details: [] },
    ]);

    return [workspace, machine, workspace.url()];
}

async function onlineMachine(workspace: Workspace, name: string, services: Row[] = []): Promise<Machine> {
    const machine = await MachineFactory.new()
        .for(workspace)
        .create({ name, ip_address: '203.0.113.' + crypto.randomInt(2, 251) });
    await machine
        .forceFill({
            uid: crypto.randomUUID(),
            last_seen_at: now(),
            inventory: { services },
        })
        .save();

    return machine;
}

async function s3Destination(workspace: Workspace): Promise<BackupDestination> {
    const destination = new BackupDestination({
        name: 'R2',
        type: 's3',
        settings: {
            endpoint: 'acc.r2.cloudflarestorage.com',
            region: 'auto',
            bucket: 'worlds',
            access_key: 'AKIA1',
            secret_key: 'shh-secret',
            path_style: true,
            prefix: 'serveros',
        },
    });
    destination.workspace_id = workspace.id;
    await destination.save();

    return destination;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function commandsSent(): Record<string, any>[] {
    return Http.recorded()
        .map(([request]) => request)
        .filter((r: ClientRequest) => r.url().endsWith('/commands'))
        .map((r: ClientRequest) => JSON.parse(r.body()));
}

async function ingestJob(machine: Machine, job: DaemonJob, payload: Row): Promise<void> {
    (
        await postJson(
            '/api/gateway/machines/' + machine.uid + '/ingest',
            { envelopes: [{ v: 1, kind: 'job_update', payload: { job_id: job.id, ...payload } }] },
            { 'X-Gateway-Secret': 'test-gateway-secret' },
        )
    ).assertOk();
}

const fresh = async <T extends { fresh(): Promise<T | null> }>(model: T): Promise<T> => (await model.fresh())!;

async function receiverJobs(): Promise<DaemonJob[]> {
    return DaemonJob.query().where('kind', 'backup_receiver').orderBy('created_at').orderBy('id').get();
}

async function lastReceiverJob(): Promise<DaemonJob> {
    return (await DaemonJob.query().where('kind', 'backup_receiver').orderByDesc('created_at').orderByDesc('id').first())!;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const jobOf = (job: DaemonJob): Record<string, any> => (job.command as Row).job as Record<string, any>;

test('an S3 bucket is checked with a test upload, and its keys are kept encrypted', async () => {
    const [workspace, , base] = await backupWorkspace();

    (
        await actingAs(await owner(workspace)).post(base + '/backup-destinations', {
            type: 's3',
            name: 'Worlds',
            endpoint: 'https://s3.eu-west-2.amazonaws.com/',
            region: 'eu-west-2',
            bucket: 'my-worlds',
            access_key: 'AKIA1',
            secret_key: 'shh-secret',
            path_style: false,
            prefix: '/serveros/',
        })
    )
        .assertRedirect()
        .assertSessionHasNoErrors();

    const destination = await BackupDestination.query().sole();
    expect(destination.settings!.endpoint).toBe('s3.eu-west-2.amazonaws.com');
    expect(destination.settings!.prefix).toBe('serveros');
    expect(destination.status).toBe('ready');
    expect(destination.getRawOriginal('settings')).not.toContain('shh-secret');

    Http.assertSent(
        (r) => r.method() === 'PUT' && r.url() === 'https://my-worlds.s3.eu-west-2.amazonaws.com/serveros/.serveros-check' && r.header('Authorization')[0].startsWith('AWS4-HMAC-SHA256 Credential=AKIA1/'),
    );
});

test('an S3 endpoint that points into a private network is refused before anything is sent, except on self-hosted', async () => {
    const [workspace] = await backupWorkspace();
    const me = await owner(workspace);
    // PHP's routes keep the domain they booted with; here they follow the edition, so the
    // address is read again after the switch.
    const add = () =>
        actingAs(me).post(workspace.url() + '/backup-destinations', {
            type: 's3',
            name: 'LAN',
            endpoint: 'minio.internal.example:9000',
            region: 'us-east-1',
            bucket: 'worlds',
            access_key: 'AKIA1',
            secret_key: 'shh',
            path_style: true,
        });

    (await add()).assertSessionHasErrors({ probe: "Couldn't reach minio.internal.example:9000, or it points into a private network." });
    Http.assertNotSent((r) => r.method() === 'PUT');

    config({ 'serveros.edition': 'self-hosted' });
    (await add()).assertSessionHasNoErrors();
    Http.assertSent((r) => r.method() === 'PUT' && r.url() === 'https://minio.internal.example:9000/worlds/.serveros-check');
    expect(await BackupDestination.query().count()).toBe(1);
});

test('the S3 check connects to the address it vetted and does not follow redirects', async () => {
    let options: HttpOptions | null = null;
    const [workspace, , base] = await backupWorkspace((request: ClientRequest, o: HttpOptions) => {
        if (request.method() === 'PUT') options = o;

        return Http.response('', 302, { Location: 'http://169.254.169.254/latest/meta-data/' });
    });

    (
        await actingAs(await owner(workspace)).post(base + '/backup-destinations', {
            type: 's3',
            name: 'Worlds',
            endpoint: 's3.eu-west-2.amazonaws.com',
            region: 'eu-west-2',
            bucket: 'my-worlds',
            access_key: 'AKIA1',
            secret_key: 'shh',
        })
    ).assertSessionHasErrors({ probe: 'The storage answered HTTP 302.' });

    const sent = options as HttpOptions | null;
    expect(sent?.allow_redirects ?? null).toBe(false);
    expect(sent?.curl?.[CURLOPT_RESOLVE] ?? null).toEqual(['my-worlds.s3.eu-west-2.amazonaws.com:443:52.95.150.10']);
    expect(await BackupDestination.query().count()).toBe(0);
});

test('a bucket that turns the keys down is not added, and says why', async () => {
    const [workspace, , base] = await backupWorkspace(Http.response('<Error><Code>SignatureDoesNotMatch</Code></Error>', 403));

    const response = (
        await actingAs(await owner(workspace)).post(base + '/backup-destinations', {
            type: 's3',
            name: 'Worlds',
            endpoint: 's3.eu-west-2.amazonaws.com',
            region: 'eu-west-2',
            bucket: 'my-worlds',
            access_key: 'AKIA1',
            secret_key: 'wrong',
        })
    )
        .assertSessionHasErrors({ probe: 'Those keys were turned down. Check the access key and secret.' })
        .assertSessionHasInput('bucket', 'my-worlds');

    expect(await BackupDestination.query().count()).toBe(0);
    const old = response.session!.getOldInput<Record<string, unknown>>();
    expect(old).not.toHaveProperty('secret_key');
    expect(old).not.toHaveProperty('access_key');
});

test('setting a receiver up again makes a new key pair, and is recorded', async () => {
    const [workspace, , base] = await backupWorkspace();
    const me = await owner(workspace);
    const receiver = await onlineMachine(workspace, 'vault');
    (await actingAs(me).post(base + '/backup-destinations', { type: 'machine', name: 'Vault', machine_id: receiver.id })).assertSessionHasNoErrors();
    const destination = await BackupDestination.query().sole();
    const before = destination.public_key;

    (await actingAs(me).post(base + `/backup-destinations/${destination.id}/retry`)).assertSessionHasNoErrors();

    expect((await fresh(destination)).public_key).not.toBe(before);
    expect(await DaemonJob.query().where('kind', 'backup_receiver').count()).toBe(2);
    expect(await Activity.query().orderBy('id').pluck('action')).toEqual(['backup_destination.add', 'backup_destination.retry']);
});

test('another machine is set up as a receiver and becomes ready with its host key', async () => {
    const [workspace, , base] = await backupWorkspace();
    const receiver = await onlineMachine(workspace, 'vault');

    (await actingAs(await owner(workspace)).post(base + '/backup-destinations', { type: 'machine', name: 'Vault', machine_id: receiver.id })).assertSessionHasNoErrors();

    const destination = await BackupDestination.query().sole();
    expect(destination.status).toBe('setting_up');
    expect(destination.public_key).toMatch(/^ssh-ed25519 /);
    expect(destination.private_key).toContain('OPENSSH PRIVATE KEY');

    const job = await DaemonJob.query().where('kind', 'backup_receiver').sole();
    expect(job.machine_id).toBe(receiver.id);
    expect(jobOf(job).public_key).toBe(destination.public_key);

    await ingestJob(receiver, job, { state: 'succeeded', result: { user: 'serveros-backups', host_key: 'ssh-ed25519 AAAAhost' } });

    expect((await fresh(destination)).status).toBe('ready');
    expect((await fresh(destination)).host_key).toBe('ssh-ed25519 AAAAhost');
    matchArray(await (await fresh(destination)).forDaemon(), {
        type: 'sftp',
        host: receiver.ip_address,
        user: 'serveros-backups',
        host_key: 'ssh-ed25519 AAAAhost',
    });
});

test('a receiver is always told every key its destinations use, so a removed one stops working there', async () => {
    const [workspace, , base] = await backupWorkspace();
    const me = await owner(workspace);
    const receiver = await onlineMachine(workspace, 'vault');
    for (const name of ['Vault', 'Vault 2']) {
        (await actingAs(me).post(base + '/backup-destinations', { type: 'machine', name, machine_id: receiver.id })).assertSessionHasNoErrors();
    }
    const [first, second] = await BackupDestination.query().orderBy('id').get();

    const sent = (await receiverJobs()).map(jobOf);
    matchArray(sent[1], { public_key: second.public_key, public_keys: [first.public_key, second.public_key] });

    (await actingAs(me).delete(base + `/backup-destinations/${first.id}`)).assertSessionHasNoErrors();

    matchArray(jobOf(await lastReceiverJob()), { public_key: '', public_keys: [second.public_key] });

    (await actingAs(me).delete(base + `/backup-destinations/${second.id}`)).assertSessionHasNoErrors();
    expect(jobOf(await lastReceiverJob()).public_keys).toEqual([]);
});

test('a receiver that moves workspace takes its destination, and machines left behind lose it and its key', async () => {
    const [workspace, , base] = await backupWorkspace();
    const me = await owner(workspace);
    const receiver = await onlineMachine(workspace, 'vault');
    const mover = await onlineMachine(workspace, 'web');
    const stayer = await onlineMachine(workspace, 'db');
    (await actingAs(me).post(base + '/backup-destinations', { type: 'machine', name: 'Vault', machine_id: receiver.id })).assertSessionHasNoErrors();
    const destination = await BackupDestination.query().sole();
    const oldKey = destination.public_key;
    await mover.forceFill({ backup_destination_id: destination.id, backup_schedule: 'daily' }).save();
    await stayer.forceFill({ backup_destination_id: destination.id, backup_schedule: 'daily' }).save();
    const to = await WorkspaceFactory.new().create({ owner_id: workspace.owner_id });

    const notes = await MoveMachines.make().move([await fresh(receiver), await fresh(mover)], to, me);

    expect((await fresh(destination)).workspace_id).toBe(to.id);
    expect(await BackupDestination.query().count()).toBe(1);
    expect((await fresh(mover)).backup_destination_id).toBe(destination.id);
    expect((await fresh(stayer)).backup_destination_id).toBeNull();
    expect(notes).toContain("db: its backups went to vault, which moved, so they're off until you pick a destination.");
    expect((await fresh(destination)).public_key).not.toBe(oldKey);
    expect(jobOf(await lastReceiverJob()).public_keys).toEqual([(await fresh(destination)).public_key]);
});

test('a machine that moves away from a receiver leaves it with a new key', async () => {
    const [workspace, , base] = await backupWorkspace();
    const me = await owner(workspace);
    const receiver = await onlineMachine(workspace, 'vault');
    const mover = await onlineMachine(workspace, 'web');
    (await actingAs(me).post(base + '/backup-destinations', { type: 'machine', name: 'Vault', machine_id: receiver.id })).assertSessionHasNoErrors();
    const destination = await BackupDestination.query().sole();
    const oldKey = destination.public_key;
    await mover.forceFill({ backup_destination_id: destination.id }).save();
    const to = await WorkspaceFactory.new().create({ owner_id: workspace.owner_id });

    await MoveMachines.make().move([await fresh(mover)], to, me);

    expect((await fresh(destination)).workspace_id).toBe(workspace.id);
    expect((await fresh(mover)).backup_destination_id).toBeNull();
    expect((await fresh(destination)).public_key).not.toBe(oldKey);
    expect(jobOf(await lastReceiverJob()).public_keys).toEqual([(await fresh(destination)).public_key]);
});

test('a machine picks a destination and schedule, but never itself', async () => {
    const [workspace, machine, base] = await backupWorkspace();
    const me = await owner(workspace);
    const destination = await s3Destination(workspace);

    (await actingAs(me).put(base + `/machines/${machine.id}/backups`, { destination_id: null, schedule: 'daily' })).assertSessionHasErrors('schedule');

    (await actingAs(me).put(base + `/machines/${machine.id}/backups`, { destination_id: destination.id, schedule: 'daily' })).assertSessionHasNoErrors();
    expect((await fresh(machine)).backup_destination_id).toBe(destination.id);
    expect((await fresh(machine)).backup_schedule).toBe('daily');

    const self = new BackupDestination({ name: 'Itself', type: 'machine', machine_id: machine.id });
    self.workspace_id = workspace.id;
    await self.save();
    (await actingAs(me).put(base + `/machines/${machine.id}/backups`, { destination_id: self.id, schedule: 'daily' })).assertSessionHasErrors('destination_id');

    const other = await s3Destination(await WorkspaceFactory.new().create());
    (await actingAs(me).put(base + `/machines/${machine.id}/backups`, { destination_id: other.id, schedule: 'daily' })).assertSessionHasErrors('destination_id');
});

test('backing up sends each managed service with the destination, and results land in history', async () => {
    const [workspace, machine, base] = await backupWorkspace();
    const me = await owner(workspace);
    await machine.forceFill({ backup_destination_id: (await s3Destination(workspace)).id }).save();

    (await actingAs(me).postJson(base + `/machines/${machine.id}/backups/run`)).assertAccepted().assertJson({ started: 1 });

    const sent = commandsSent();
    expect(sent).toHaveLength(1);
    matchArray(sent[0].command.job, { type: 'backup_to', service: 'docker:mc', reason: 'manual', prefix: `serveros/${workspace.slug}/game-box` });
    matchArray(sent[0].command.job.destination, { type: 's3', bucket: 'worlds', secret_key: 'shh-secret' });

    const backup = await Backup.query().sole();
    const job = await DaemonJob.query().findOrFail(backup.daemon_job_id);
    await ingestJob(machine, job, { state: 'succeeded', result: { bytes: 123456, location: 's3://worlds/serveros/x/1' } });

    const after = await fresh(backup);
    expect(after.state).toBe('succeeded');
    expect(after.bytes).toBe(123456);
    expect(after.location).toBe('s3://worlds/serveros/x/1');
    expect((await fresh(machine)).last_backup_at).not.toBeNull();

    (await actingAs(me).get(base + '/backups')).assertInertia((page) =>
        page
            .component('workspace/Backups')
            .where('machines.0.services', 1)
            .where('destinations.0.where', 's3://worlds/serveros')
            .missing('destinations.0.settings.secretKey')
            .where('history.0.state', 'succeeded')
            .etc(),
    );
});

test('a failed backup includes the dump tool error after the exit code', async () => {
    const [workspace, machine, base] = await backupWorkspace();
    await machine.forceFill({ backup_destination_id: (await s3Destination(workspace)).id }).save();
    (await actingAs(await owner(workspace)).postJson(base + `/machines/${machine.id}/backups/run`)).assertAccepted();
    const backup = await Backup.query().sole();
    const line = 'pg_dumpall: error: connection failed: FATAL: role "root" does not exist';
    await ingestJob(machine, await DaemonJob.query().findOrFail(backup.daemon_job_id), {
        state: 'failed',
        error: { phase: 'dump', message: 'pg_dumpall exited 1', output_tail: ['pg_dumpall: warning: something minor', line] },
    });
    expect((await fresh(backup)).error).toBe('pg_dumpall exited 1: ' + line);
});

test('a container with nothing outside it is skipped, not failed', async () => {
    const [workspace, machine, base] = await backupWorkspace();
    await machine.forceFill({ backup_destination_id: (await s3Destination(workspace)).id, last_backup_at: null }).save();
    (await actingAs(await owner(workspace)).postJson(base + `/machines/${machine.id}/backups/run`)).assertAccepted();

    const backup = await Backup.query().sole();
    await ingestJob(machine, await DaemonJob.query().findOrFail(backup.daemon_job_id), {
        state: 'failed',
        error: { phase: 'backup', message: 'serveros-mc-mc-1 keeps no data outside its container' },
    });

    expect((await fresh(backup)).state).toBe('skipped');
    expect((await fresh(machine)).last_backup_at).toBeNull();
});

test('services the daemon says have nothing to copy aren’t backed up', async () => {
    config({ 'daemon.commands_enabled': true, 'daemon.gateway_internal_url': 'http://127.0.0.1:8090' });
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202) });
    const workspace = await WorkspaceFactory.new().create();
    const machine = await onlineMachine(workspace, 'box', [
        { key: 'systemd:docker.service', name: 'docker', kind: 'other', details: { managed: 'true', backup: 'none' } },
        { key: 'systemd:postgresql.service', name: 'postgresql', kind: 'database', details: { managed: 'true', backup: 'pg_dumpall' } },
        { key: 'docker:old', name: 'old', kind: 'app', details: { managed: 'true' } },
    ]);

    expect(machine.backupableServices().map((s) => s.key)).toEqual(['systemd:postgresql.service', 'docker:old']);

    const only = await onlineMachine(workspace, 'proxy-box', [{ key: 'systemd:caddy.service', name: 'caddy', kind: 'proxy', details: { managed: 'true', backup: 'none' } }]);
    await only.forceFill({ backup_destination_id: (await s3Destination(workspace)).id }).save();
    expect(await BackupRunner.make().unavailable(only)).toBe('Nothing ServerOS manages on it has data to back up. Deploy or adopt an app or database first.');
});

test('a service with no data the daemon can copy is skipped, not failed', async () => {
    const [workspace, machine, base] = await backupWorkspace();
    await machine.forceFill({ backup_destination_id: (await s3Destination(workspace)).id }).save();
    (await actingAs(await owner(workspace)).postJson(base + `/machines/${machine.id}/backups/run`)).assertAccepted();

    const backup = await Backup.query().sole();
    await ingestJob(machine, await DaemonJob.query().findOrFail(backup.daemon_job_id), {
        state: 'failed',
        error: { phase: 'backup', message: 'ServerOS does not know how to snapshot docker' },
    });

    const after = await fresh(backup);
    expect(after.state).toBe('skipped');
    expect(after.error).toBeNull();
    expect(await Activity.query().where('action', 'backup.failed').exists()).toBe(false);
});

test('backing up needs a destination and something managed', async () => {
    const [workspace, machine, base] = await backupWorkspace();
    const me = await owner(workspace);

    (await actingAs(me).postJson(base + `/machines/${machine.id}/backups/run`)).assertConflict().assertJson({ error: 'Choose where its backups go first.' });

    const bare = await onlineMachine(workspace, 'empty');
    await bare.forceFill({ backup_destination_id: (await s3Destination(workspace)).id }).save();
    (await actingAs(me).postJson(base + `/machines/${bare.id}/backups/run`)).assertConflict().assertJson({ error: 'Nothing on it is managed by ServerOS yet. Deploy or adopt a service first.' });

    (await actingAs(await UserFactory.new().create()).postJson(base + `/machines/${machine.id}/backups/run`)).assertForbidden();
});

test('scheduled backups run when due and not again until the next one', async () => {
    const [workspace, machine] = await backupWorkspace();
    await machine.forceFill({ backup_destination_id: (await s3Destination(workspace)).id, backup_schedule: 'daily' }).save();
    const off = await onlineMachine(workspace, 'off', [{ key: 'docker:x', name: 'x', kind: 'app', ports: [], details: { managed: 'true' } }]);

    await artisan('backups:run-due').assertSuccessful();
    await artisan('backups:run-due').assertSuccessful();

    expect(await Backup.query().where('machine_id', machine.id).where('trigger', 'scheduled').count()).toBe(1);
    expect(await Backup.query().where('machine_id', off.id).count()).toBe(0);

    travel(24).hours();
    await machine.forceFill({ last_seen_at: now() }).save();
    await artisan('backups:run-due').assertSuccessful();
    expect(await Backup.query().where('machine_id', machine.id).count()).toBe(2);
});

test('removing a destination turns off the schedules that used it', async () => {
    const [workspace, machine, base] = await backupWorkspace();
    const destination = await s3Destination(workspace);
    await machine.forceFill({ backup_destination_id: destination.id, backup_schedule: 'daily' }).save();

    (await actingAs(await owner(workspace)).delete(base + `/backup-destinations/${destination.id}`)).assertRedirect();

    const after = await fresh(machine);
    expect(after.backup_destination_id).toBeNull();
    expect(after.backup_schedule).toBe('off');
});

test('S3 requests are signed the AWS way', async () => {
    const headers = S3Probe.make().sign(
        { region: 'us-east-1', access_key: 'AKIAIOSFODNN7EXAMPLE', secret_key: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY' },
        'examplebucket.s3.amazonaws.com',
        '/test%24file.text',
        '',
        '20130524T000000Z',
    );

    expect(headers['x-amz-content-sha256']).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(headers.Authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE\/20130524\/us-east-1\/s3\/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=/);
});

async function finishedBackup(machine: Machine, snapshot: string, extra: Row = {}): Promise<Backup> {
    const backup = (await machine.backups().create({ service: 'docker:mc', service_name: 'serveros-mc-mc-1', trigger: 'manual', state: 'succeeded' })) as Backup;
    await backup.forceFill({ snapshot, finished_at: now(), ...extra }).save();

    return backup;
}

/** A backup run from the panel that the daemon finished, as it ran it (with the number to keep, when it can take one). */
async function backedUp(workspace: Workspace, machine: Machine, base: string, snapshot: string, state = 'succeeded'): Promise<Backup> {
    (await actingAs(await owner(workspace)).postJson(base + `/machines/${machine.id}/backups/run`)).assertAccepted();
    const backup = (await Backup.query().where('machine_id', machine.id).where('state', 'queued').latest('id').first())!;
    await ingestJob(
        machine,
        await DaemonJob.query().findOrFail(backup.daemon_job_id),
        state === 'succeeded' ? { state: 'succeeded', result: { snapshot } } : { state: 'failed', error: { phase: 'upload', message: 'upload failed' } },
    );

    return fresh(backup);
}

test('a backup keeps the snapshot the daemon took, so it can be restored', async () => {
    const [workspace, machine, base] = await backupWorkspace();
    const me = await owner(workspace);
    await machine.forceFill({ backup_destination_id: (await s3Destination(workspace)).id }).save();
    (await actingAs(me).postJson(base + `/machines/${machine.id}/backups/run`)).assertAccepted();

    const backup = await Backup.query().sole();
    await ingestJob(machine, await DaemonJob.query().findOrFail(backup.daemon_job_id), {
        state: 'succeeded',
        result: { snapshot: '1760000000-manual', bytes: 10, location: 's3://worlds/x' },
    });

    expect((await fresh(backup)).snapshot).toBe('1760000000-manual');
    (await actingAs(me).get(base + '/backups')).assertInertia((page) => page.where('history.0.cannotRestore', null).where('history.0.restore', null).etc());
});

test('restoring needs the service name typed, then sends the snapshot to the machine', async () => {
    const [workspace, machine, base] = await backupWorkspace();
    const me = await owner(workspace);
    const backup = await finishedBackup(machine, '1760000000-manual');

    (await actingAs(me).postJson(base + `/backups/${backup.id}/restore`, { confirm: 'nope' })).assertUnprocessable().assertJsonPath('errors.confirm.0', 'Type the service’s name to confirm.');
    expect(commandsSent()).toEqual([]);

    (await actingAs(me).postJson(base + `/backups/${backup.id}/restore`, { confirm: 'serveros-mc-mc-1' })).assertAccepted();

    expect(commandsSent()[0].command.job).toEqual({ type: 'restore', service: 'docker:mc', snapshot: '1760000000-manual' });
    expect((await fresh(backup)).restore_state).toBe('queued');
    expect((await Activity.query().where('action', 'backup.restore').sole()).subject).toBe('serveros-mc-mc-1');

    (await actingAs(me).postJson(base + `/backups/${backup.id}/restore`, { confirm: 'serveros-mc-mc-1' }))
        .assertStatus(409)
        .assertJsonPath('error', 'serveros-mc-mc-1 is being restored now. Wait for it to finish.');
});

test('a container recreated since its backup is restored under its new key', async () => {
    const [workspace, machine, base] = await backupWorkspace();
    const backup = await finishedBackup(machine, 'snap');
    await backup.forceFill({ service: 'docker:gone' }).save();

    (await actingAs(await owner(workspace)).postJson(base + `/backups/${backup.id}/restore`, { confirm: 'serveros-mc-mc-1' })).assertAccepted();

    matchArray(commandsSent()[0].command.job, { service: 'docker:mc', snapshot: 'snap' });
});

test('a finished restore adds the snapshot taken before it, which undoes it', async () => {
    const [workspace, machine, base] = await backupWorkspace();
    const me = await owner(workspace);
    const backup = await finishedBackup(machine, '1760000000-manual');
    (await actingAs(me).postJson(base + `/backups/${backup.id}/restore`, { confirm: 'serveros-mc-mc-1' })).assertAccepted();
    const job = await DaemonJob.query().findOrFail((await fresh(backup)).restore_job_id);

    await ingestJob(machine, job, { state: 'running' });
    await ingestJob(machine, job, { state: 'succeeded', result: { restored: '1760000000-manual', pre_restore_snapshot: '1760009999-prerestore' } });
    await ingestJob(machine, job, { state: 'succeeded', result: { restored: '1760000000-manual', pre_restore_snapshot: '1760009999-prerestore' } });

    const undo = await Backup.query().where('trigger', 'pre-restore').sole();
    const after = await fresh(backup);
    expect(after.restore_state).toBe('succeeded');
    expect(after.restored_at).not.toBeNull();
    expect(undo.snapshot).toBe('1760009999-prerestore');
    expect(undo.state).toBe('succeeded');
    expect(undo.service).toBe('docker:mc');

    (await actingAs(me).postJson(base + `/backups/${undo.id}/restore`, { confirm: 'serveros-mc-mc-1' })).assertAccepted();
    expect(commandsSent()[1].command.job.snapshot).toBe('1760009999-prerestore');
});

test('only the backups still kept on the machine can be restored', async () => {
    const [workspace, machine, base] = await backupWorkspace();
    const me = await owner(workspace);
    const old = await finishedBackup(machine, 'old');
    for (let i = 1; i <= 7; i++) {
        await finishedBackup(machine, `new-${i}`);
    }

    (await actingAs(me).postJson(base + `/backups/${old.id}/restore`, { confirm: 'serveros-mc-mc-1' }))
        .assertStatus(409)
        .assertJsonPath('error', (e: string) => e.includes('no longer kept on game-box'));

    const failed = (await machine.backups().create({ service: 'docker:mc', service_name: 'serveros-mc-mc-1', trigger: 'manual', state: 'failed' })) as Backup;
    (await actingAs(me).postJson(base + `/backups/${failed.id}/restore`, { confirm: 'serveros-mc-mc-1' })).assertStatus(409);
});

test('while no daemon release can keep another number, the page doesn’t offer one and a request says it can’t be chosen yet', async () => {
    // Set empty: no release named.
    config({ 'daemon.backup_keep_since': null });
    const [workspace, machine, base] = await backupWorkspace();
    const me = await owner(workspace);
    const destination = await s3Destination(workspace);
    await machine.forceFill({ backup_destination_id: destination.id, daemon_version: '0.1.1-pre.53' }).save();

    expect((await fresh(machine)).backup_keep).toBe(7);
    (await actingAs(me).get(base + '/backups')).assertInertia((page) => page.where('keepReleased', false).where('machines.0.keep', 7).where('machines.0.canChooseKeep', false).etc());

    (await actingAs(me).put(base + `/machines/${machine.id}/backups`, { destination_id: destination.id, schedule: 'daily', keep: 14 })).assertSessionHasErrors({
        keep: 'game-box keeps the last 7 backups of each service. The number can’t be chosen yet.',
    });
    (await actingAs(me).put(base + `/machines/${machine.id}/backups`, { destination_id: destination.id, schedule: 'daily', keep: 7 })).assertSessionHasNoErrors();
    expect((await fresh(machine)).backup_keep).toBe(7);

    (await actingAs(me).postJson(base + `/machines/${machine.id}/backups/run`)).assertAccepted();
    expect(commandsSent()[0].command.job).not.toHaveProperty('keep');

    // A number saved while the daemon could take it isn't the one in force now.
    await machine.forceFill({ backup_keep: 14 }).save();
    (await actingAs(me).put(base + `/machines/${machine.id}/backups`, { destination_id: destination.id, schedule: 'daily', keep: 7 })).assertSessionHasNoErrors();
    (await actingAs(me).put(base + `/machines/${machine.id}/backups`, { destination_id: destination.id, schedule: 'daily', keep: 14 })).assertSessionHasErrors('keep');
    expect((await fresh(machine)).backup_keep).toBe(14);
});

test('once a daemon release can, a machine on an older daemon is told to update it', async () => {
    config({ 'daemon.backup_keep_since': '0.1.1-pre.60' });
    const [workspace, machine, base] = await backupWorkspace();
    const me = await owner(workspace);
    const destination = await s3Destination(workspace);
    await machine.forceFill({ backup_destination_id: destination.id, daemon_version: '0.1.1-pre.55' }).save();

    (await actingAs(me).get(base + '/backups')).assertInertia((page) => page.where('keepReleased', true).where('machines.0.keep', 7).where('machines.0.canChooseKeep', false).etc());
    (await actingAs(me).put(base + `/machines/${machine.id}/backups`, { destination_id: destination.id, schedule: 'daily', keep: 14 })).assertSessionHasErrors({
        keep: 'game-box keeps the last 7 backups of each service. Update its daemon to choose a different number.',
    });
    expect((await fresh(machine)).backup_keep).toBe(7);
});

pestTest(
    'unless told otherwise, the panel takes v0.1.1-pre.59 as the first daemon release that keeps another number',
    {
        'the release before': ['v0.1.1-pre.58', false],
        'that release': ['v0.1.1-pre.59', true],
    } as Record<string, [string, boolean]>,
    async (version, canChoose) => {
        const [workspace, machine, base] = await backupWorkspace();
        const me = await owner(workspace);
        const destination = await s3Destination(workspace);
        await machine.forceFill({ backup_destination_id: destination.id, daemon_version: version }).save();

        (await actingAs(me).get(base + '/backups')).assertInertia((page) => page.where('keepReleased', true).where('machines.0.canChooseKeep', canChoose).etc());
        const response = await actingAs(me).put(base + `/machines/${machine.id}/backups`, { destination_id: destination.id, schedule: 'daily', keep: 2 });
        if (canChoose) response.assertSessionHasNoErrors();
        else response.assertSessionHasErrors({ keep: 'game-box keeps the last 7 backups of each service. Update its daemon to choose a different number.' });
        expect((await fresh(machine)).backup_keep).toBe(canChoose ? 2 : 7);
    },
);

test('the oldest backup a machine keeps can’t be restored on a daemon whose pre-restore snapshot would remove it', async () => {
    const [workspace, machine, base] = await backupWorkspace();
    const me = await owner(workspace);
    const kept: Backup[] = [];
    for (let i = 1; i <= 7; i++) kept.push(await finishedBackup(machine, `snap-${i}`));

    (await actingAs(me).get(base + '/backups/history')).assertInertia((page) =>
        page
            .where('history.5.cannotRestore', null)
            .where('history.6.cannotRestore', (why: string) => why.includes('oldest backup game-box keeps'))
            .etc(),
    );

    (await actingAs(me).postJson(base + `/backups/${kept[0].id}/restore`, { confirm: 'serveros-mc-mc-1' }))
        .assertStatus(409)
        .assertJsonPath('error', 'It’s the oldest backup game-box keeps of this service, and the snapshot taken just before a restore would remove it first. Restore a newer one.');
    expect(commandsSent()).toEqual([]);

    (await actingAs(me).postJson(base + `/backups/${kept[1].id}/restore`, { confirm: 'serveros-mc-mc-1' })).assertAccepted();
    matchArray(commandsSent()[0].command.job, { type: 'restore', snapshot: 'snap-2' });
    expect(commandsSent()[0].command.job).not.toHaveProperty('keep');
});

test('keeping more never offers backups the machine already removed, even after a second raise', async () => {
    config({ 'daemon.backup_keep_since': '0.1.1-pre.60' });
    const [workspace, machine, base] = await backupWorkspace();
    const me = await owner(workspace);
    const destination = await s3Destination(workspace);
    await machine.forceFill({ backup_destination_id: destination.id, daemon_version: '0.1.1-pre.60' }).save();
    const ids: number[] = [];
    for (let i = 1; i <= 10; i++) ids.push((await finishedBackup(machine, `snap-${i}`)).id);
    const kept = async () => BackupRunner.keptOnMachine(await fresh(machine), 'docker:mc');
    const keep = async (n: number) => (await actingAs(me).put(base + `/machines/${machine.id}/backups`, { destination_id: destination.id, schedule: 'daily', keep: n })).assertSessionHasNoErrors();
    expect(await kept()).toEqual(ids.slice(3).reverse());

    // 7 were kept; going to 10, then 14, removes nothing more but brings
    // back none of the 3 already removed.
    await keep(10);
    await keep(14);
    expect((await fresh(machine)).backup_kept_from).toEqual({ 'docker:mc': ids[3] });
    expect(await kept()).toEqual(ids.slice(3).reverse());
    (await actingAs(me).postJson(base + `/backups/${ids[2]}/restore`, { confirm: 'serveros-mc-mc-1' }))
        .assertStatus(409)
        .assertJsonPath('error', (e: string) => e.includes('no longer kept on game-box'));

    // New backups fill the higher number, up to 14.
    const added: number[] = [];
    for (let i = 1; i <= 8; i++) added.push((await finishedBackup(machine, `new-${i}`)).id);
    added.push((await backedUp(workspace, machine, base, 'new-9')).id);
    expect(await kept()).toEqual([...ids.slice(5), ...added].reverse());

    // Lowering then raising again before a backup prunes is safe too: it
    // counts what the lower number left.
    await keep(3);
    await keep(14);
    expect(await kept()).toEqual(added.slice(6).reverse());
});

test('a machine keeps fewer only once each service has backed up on a daemon that was sent the number', async () => {
    config({ 'daemon.backup_keep_since': '0.1.1-pre.60' });
    const [workspace, machine, base] = await backupWorkspace();
    const me = await owner(workspace);
    const destination = await s3Destination(workspace);
    await machine.forceFill({ backup_destination_id: destination.id, daemon_version: '0.1.1-pre.55' }).save();

    // Before the update: one good backup, then six whose uploads failed. The
    // old daemon counted all seven, and the new one can't tell them apart.
    const good = await backedUp(workspace, machine, base, 'good');
    for (let i = 1; i <= 6; i++) {
        expect((await backedUp(workspace, machine, base, `failed-${i}`, 'failed')).keep).toBeNull();
    }
    await machine.forceFill({ daemon_version: '0.1.1-pre.60' }).save();
    const restorable = async () => BackupRunner.make().cannotRestore(await fresh(good));
    expect(await restorable()).toBeNull();

    const why =
        'Back up serveros-mc-mc-1 once more before game-box keeps fewer. Its daemon can’t tell failed uploads from before its update apart from good ones, so a lower number now could remove the only backup that worked.';
    const keep = async (n: number) => actingAs(me).put(base + `/machines/${machine.id}/backups`, { destination_id: destination.id, schedule: 'daily', keep: n });
    (await keep(3)).assertSessionHasErrors({ keep: why });
    (await actingAs(me).get(base + '/backups')).assertInertia((page) => page.where('machines.0.cannotKeepFewer', why).etc());

    // Keeping more is still fine, and keeping fewer than that isn't.
    (await keep(14)).assertSessionHasNoErrors();
    (await keep(10)).assertSessionHasErrors({ keep: why });

    // A failed upload on the new daemon doesn't count, so it doesn't help.
    expect((await backedUp(workspace, machine, base, 'failed', 'failed')).keep).toBe(14);
    (await keep(3)).assertSessionHasErrors({ keep: why });

    // At 14 the machine still has all 8 that count, the good one included.
    const added = await backedUp(workspace, machine, base, 'new');
    expect(await restorable()).toBeNull();
    (await actingAs(me).get(base + '/backups')).assertInertia((page) => page.where('machines.0.cannotKeepFewer', null).etc());

    // At 3 it keeps the new one and the two newest failed uploads, so the
    // good one is no longer offered: the daemon removes it at its next prune.
    (await keep(3)).assertSessionHasNoErrors();
    expect((await fresh(machine)).backup_keep).toBe(3);
    expect(await BackupRunner.keptOnMachine(await fresh(machine), 'docker:mc')).toEqual([added.id]);
    expect(await restorable()).toContain('no longer kept on game-box');
});

/** Runs a backup from the panel and has the machine answer its job with `payload`. */
async function backupAnswered(workspace: Workspace, machine: Machine, base: string, payload: Row): Promise<Backup> {
    (await actingAs(await owner(workspace)).postJson(base + `/machines/${machine.id}/backups/run`)).assertAccepted();
    const backup = (await Backup.query().where('machine_id', machine.id).where('state', 'queued').latest('id').first())!;
    await ingestJob(machine, await DaemonJob.query().findOrFail(backup.daemon_job_id), payload);

    return fresh(backup);
}

test('a refused run, or one that failed before its snapshot, takes no place', async () => {
    // $this->withoutMiddleware(ThrottlePerRoute::class): the route's limit is cleared before each run instead.
    const run = async <T>(fn: () => Promise<T>): Promise<T> => {
        await Cache.flush();
        return fn();
    };
    const [workspace, machine, base] = await backupWorkspace();
    await machine.forceFill({ backup_destination_id: (await s3Destination(workspace)).id }).save();
    const good = await run(() => backedUp(workspace, machine, base, 'good'));
    const restorable = async () => BackupRunner.make().cannotRestore(await fresh(good));

    for (let i = 1; i <= 7; i++) {
        const refused = await run(() => backupAnswered(workspace, machine, base, { state: 'refused', error: { phase: 'busy', message: 'another job is running' } }));
        expect(refused.state).toBe('failed');
        expect(refused.failed_after_snapshot).toBe(false);
    }
    for (const phase of ['backup', 'prepare', 'disk', 'dump', 'checksum']) {
        expect((await run(() => backupAnswered(workspace, machine, base, { state: 'failed', error: { phase, message: 'it broke' } }))).failed_after_snapshot).toBe(false);
    }
    expect(await restorable()).toBeNull();

    // A failed upload did leave a snapshot, which the daemon counts: six of
    // them fill the places ahead of the good one.
    for (let i = 1; i <= 6; i++) {
        expect((await run(() => backedUp(workspace, machine, base, `failed-${i}`, 'failed'))).failed_after_snapshot).toBe(true);
    }
    expect(await restorable()).toContain('oldest backup game-box keeps');
});

test('the migration marks the failed runs from before that may have left a snapshot', async () => {
    const [workspace, machine, base] = await backupWorkspace();
    await machine.forceFill({ backup_destination_id: (await s3Destination(workspace)).id }).save();
    const upload = await backedUp(workspace, machine, base, 'a', 'failed');
    const refused = await backupAnswered(workspace, machine, base, { state: 'refused', error: { phase: 'busy', message: 'busy' } });
    const early = await backupAnswered(workspace, machine, base, { state: 'failed', error: { phase: 'prepare', message: 'no space' } });
    const timedOut = await backupAnswered(workspace, machine, base, { state: 'timed_out' });
    const gone = await backedUp(workspace, machine, base, 'b', 'failed');
    await DaemonJob.query().whereKey(gone.daemon_job_id).delete();

    await dropColumns(db(), 'backups', ['failed_after_snapshot']);
    await addFailedAfterSnapshotToBackups.up(db());

    expect(
        (await Backup.query().whereIn('id', [upload.id, refused.id, early.id, timedOut.id, gone.id]).orderBy('id').get()).map((backup) => backup.failed_after_snapshot),
    ).toEqual([true, false, false, true, true]);
});

test('a restore queued before keeping more offers what its own prune left, and its snapshot', async () => {
    config({ 'daemon.backup_keep_since': '0.1.1-pre.60' });
    const [workspace, machine, base] = await backupWorkspace();
    const me = await owner(workspace);
    await machine.forceFill({ daemon_version: '0.1.1-pre.60', backup_keep: 2 }).save();
    const a = await finishedBackup(machine, 'a');
    const b = await finishedBackup(machine, 'b');

    (await actingAs(me).postJson(base + `/backups/${a.id}/restore`, { confirm: 'serveros-mc-mc-1' })).assertAccepted();
    const job = await DaemonJob.query().findOrFail((await fresh(a)).restore_job_id);
    expect(jobOf(job).keep).toBe(2);
    (await actingAs(me).put(base + `/machines/${machine.id}/backups`, { schedule: 'off', keep: 14 })).assertSessionHasNoErrors();

    // daemon#49 prunes when it takes the pre-restore snapshot, while that one
    // is still marked restore-unfinished and doesn't count: with keep 2, A and
    // B stay. A restore that works only removes the mark and prunes nothing,
    // so the machine has all three, and the next prune keeps 14.
    await ingestJob(machine, job, { state: 'running' });
    await ingestJob(machine, job, { state: 'succeeded', result: { restored: 'a', pre_restore_snapshot: 'p' } });

    const p = await Backup.query().where('trigger', 'pre-restore').sole();
    expect(await BackupRunner.keptOnMachine(await fresh(machine), 'docker:mc')).toEqual([p.id, b.id, a.id]);
    expect(await BackupRunner.make().cannotRestore(await fresh(a))).toBeNull();
});

test('a restore on a daemon that wasn’t sent the number counts its snapshot at once', async () => {
    const [workspace, machine, base] = await backupWorkspace();
    const kept: number[] = [];
    for (let i = 1; i <= 7; i++) kept.push((await finishedBackup(machine, `snap-${i}`)).id);

    (await actingAs(await owner(workspace)).postJson(base + `/backups/${kept[1]}/restore`, { confirm: 'serveros-mc-mc-1' })).assertAccepted();
    const job = await DaemonJob.query().findOrFail((await Backup.query().findOrFail(kept[1])).restore_job_id);
    expect(jobOf(job)).not.toHaveProperty('keep');

    // That daemon counts the pre-restore snapshot as soon as it's taken and
    // keeps 7, leaving out the one restored: the oldest goes.
    await ingestJob(machine, job, { state: 'running' });
    await ingestJob(machine, job, { state: 'succeeded', result: { restored: 'snap-2', pre_restore_snapshot: 'p' } });

    const p = await Backup.query().where('trigger', 'pre-restore').sole();
    expect(await BackupRunner.keptOnMachine(await fresh(machine), 'docker:mc')).toEqual([p.id, ...kept.slice(1).reverse()]);
    expect(await BackupRunner.make().cannotRestore(await Backup.query().findOrFail(kept[0]))).toContain('no longer kept on game-box');
    expect(await BackupRunner.make().cannotRestore(await Backup.query().findOrFail(kept[1]))).toContain('oldest backup game-box keeps');
});

test('a failed upload on a daemon that wasn’t sent the number takes one of the places kept', async () => {
    const [workspace, machine, base] = await backupWorkspace();
    await machine.forceFill({ backup_destination_id: (await s3Destination(workspace)).id }).save();
    const good: number[] = [];
    for (let i = 1; i <= 6; i++) good.push((await backedUp(workspace, machine, base, `good-${i}`)).id);
    await backedUp(workspace, machine, base, 'failed', 'failed');
    // One the panel couldn't even send to the machine never took a place.
    await machine.backups().create({ service: 'docker:mc', service_name: 'serveros-mc-mc-1', trigger: 'manual', state: 'failed' });

    // 7 places: the failed upload and the 6 good ones. The oldest of those
    // goes with the snapshot taken before a restore.
    expect(await BackupRunner.keptOnMachine(await fresh(machine), 'docker:mc')).toEqual([...good].reverse());
    expect(await BackupRunner.make().cannotRestore(await Backup.query().findOrFail(good[0]))).toContain('oldest backup game-box keeps');
    expect(await BackupRunner.make().cannotRestore(await Backup.query().findOrFail(good[1]))).toBeNull();

    await backedUp(workspace, machine, base, 'good-7');
    expect(await BackupRunner.make().cannotRestore(await Backup.query().findOrFail(good[0]))).toContain('no longer kept on game-box');
});

test('remembering where a service’s backups start never drops another service’s', async () => {
    config({ 'daemon.backup_keep_since': '0.1.1-pre.60' });
    const [, machine] = await backupWorkspace();
    await machine.forceFill({ daemon_version: '0.1.1-pre.60' }).save();
    const first = await finishedBackup(machine, 'snap-1');
    await finishedBackup(machine, 'snap-2');

    // Loaded before another request saved a place for a different service.
    const stale = await fresh(machine);
    await db()
        .updateTable('machines')
        .set({ backup_kept_from: JSON.stringify({ 'docker:db': 42 }) })
        .where('id', '=', machine.id)
        .execute();
    await BackupRunner.keep(stale, 14);

    expect((await fresh(machine)).backup_kept_from).toEqual({ 'docker:db': 42, 'docker:mc': first.id });
    expect(stale.backup_kept_from).toEqual({ 'docker:db': 42, 'docker:mc': first.id });
    expect(stale.isDirty('backup_kept_from')).toBe(false);
});

test('a backup queued before keeping more still prunes to the number it was sent', async () => {
    config({ 'daemon.backup_keep_since': '0.1.1-pre.60' });
    const [workspace, machine, base] = await backupWorkspace();
    const me = await owner(workspace);
    const destination = await s3Destination(workspace);
    await machine.forceFill({ backup_destination_id: destination.id, daemon_version: '0.1.1-pre.60', backup_keep: 3 }).save();
    const ids: number[] = [];
    for (let i = 1; i <= 3; i++) ids.push((await finishedBackup(machine, `snap-${i}`)).id);

    (await actingAs(me).postJson(base + `/machines/${machine.id}/backups/run`)).assertAccepted();
    const running = await Backup.query().where('state', 'queued').sole();
    matchArray(commandsSent()[0].command.job, { keep: 3 });

    (await actingAs(me).put(base + `/machines/${machine.id}/backups`, { destination_id: destination.id, schedule: 'daily', keep: 14 })).assertSessionHasNoErrors();
    await ingestJob(machine, await DaemonJob.query().findOrFail(running.daemon_job_id), { state: 'succeeded', result: { snapshot: 'snap-4' } });

    expect(await BackupRunner.keptOnMachine(await fresh(machine), 'docker:mc')).toEqual([running.id, ids[2], ids[1]]);
});

test('History reloaded after the number kept changes says which backups can still be restored', async () => {
    config({ 'daemon.backup_keep_since': '0.1.1-pre.60' });
    const [workspace, machine, base] = await backupWorkspace();
    const me = await owner(workspace);
    const destination = await s3Destination(workspace);
    await machine.forceFill({ backup_destination_id: destination.id, daemon_version: '0.1.1-pre.60' }).save();
    for (let i = 1; i <= 4; i++) await finishedBackup(machine, `snap-${i}`);
    await backedUp(workspace, machine, base, 'snap-5');

    const version = String((await actingAs(me).get(base + '/backups')).inertiaPage().version ?? '');
    const reload = async () =>
        (
            await actingAs(me)
                .withHeaders({ 'X-Inertia': 'true', 'X-Inertia-Version': version, 'X-Inertia-Partial-Component': 'workspace/Backups', 'X-Inertia-Partial-Data': 'machines,destinations,summary,history' })
                .get(base + '/backups')
        ).assertOk();
    expect(((await reload()).json('props.history') as Row[]).map((b) => b.cannotRestore).filter(Boolean)).toEqual([]);

    (await actingAs(me).flushHeaders().put(base + `/machines/${machine.id}/backups`, { destination_id: destination.id, schedule: 'daily', keep: 3 })).assertSessionHasNoErrors();
    expect(((await reload()).json('props.history') as Row[]).map((b) => b.cannotRestore === null)).toEqual([true, true, true, false, false]);
});

test('only people who manage machines change how many backups are kept', async () => {
    config({ 'daemon.backup_keep_since': '0.1.1-pre.60' });
    const [workspace, machine, base] = await backupWorkspace();
    const destination = await s3Destination(workspace);
    await machine.forceFill({ backup_destination_id: destination.id, daemon_version: '0.1.1-pre.60' }).save();
    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: 'viewer' });

    (await actingAs(viewer).put(base + `/machines/${machine.id}/backups`, { destination_id: destination.id, schedule: 'off', keep: 30 })).assertForbidden();
    expect((await fresh(machine)).backup_keep).toBe(7);
});

test('a daemon that can keeps the number chosen, which decides what can still be restored', async () => {
    config({ 'daemon.backup_keep_since': '0.1.1-pre.60' });
    const [workspace, machine, base] = await backupWorkspace();
    const me = await owner(workspace);
    const destination = await s3Destination(workspace);
    await machine.forceFill({ backup_destination_id: destination.id, daemon_version: '0.1.1-pre.60' }).save();

    for (const wrong of [0, 1, 91, 'all']) {
        (await actingAs(me).put(base + `/machines/${machine.id}/backups`, { destination_id: destination.id, schedule: 'daily', keep: wrong })).assertSessionHasErrors('keep');
    }
    (await actingAs(me).put(base + `/machines/${machine.id}/backups`, { destination_id: destination.id, schedule: 'daily', keep: 3 })).assertSessionHasNoErrors();
    const activity = (await Activity.query().where('action', 'backups.schedule').latest('id').first())!;
    expect((await fresh(machine)).backup_keep).toBe(3);
    matchArray(activity.meta, { schedule: 'daily', keep: 3, keptBefore: 7 });
    try {
        expect(ActivityLine.describe(activity, false).after).toBe('to daily to R2, keeping the last 3');
        setLocale('zh-CN');
        expect(ActivityLine.describe(activity, false).after).toBe('改为 每天，目标为 R2，保留最近 3 个');
        const manual = new Activity().forceFill({ action: 'backups.schedule', subject: 'game-box', meta: { schedule: 'off', keep: 3 } });
        setLocale('es');
        expect(ActivityLine.describe(manual, false).after).toBe('a solo manual, conservando las últimas 3');
        setLocale('en');
        expect(ActivityLine.describe(manual, false).after).toBe('to manual only, keeping the last 3');
    } finally {
        setLocale('en');
    }

    (await actingAs(me).put(base + `/machines/${machine.id}/backups`, { destination_id: destination.id, schedule: 'weekly' })).assertSessionHasNoErrors();
    const after = await fresh(machine);
    expect({ backup_schedule: after.backup_schedule, backup_keep: after.backup_keep }).toEqual({ backup_schedule: 'weekly', backup_keep: 3 });
    expect((await Activity.query().where('action', 'backups.schedule').latest('id').first())!.meta).not.toHaveProperty('keep');

    (await actingAs(me).postJson(base + `/machines/${machine.id}/backups/run`)).assertAccepted();
    matchArray(commandsSent()[0].command.job, { type: 'backup_to', service: 'docker:mc', keep: 3 });

    await Backup.query().delete();
    const old = await finishedBackup(machine, 'old');
    const kept: Backup[] = [];
    for (let i = 1; i <= 3; i++) kept.push(await finishedBackup(machine, `new-${i}`));

    (await actingAs(me).postJson(base + `/backups/${old.id}/restore`, { confirm: 'serveros-mc-mc-1' }))
        .assertStatus(409)
        .assertJsonPath('error', (e: string) => e.includes('which keeps the last 3 per service'));
    (await actingAs(me).postJson(base + `/backups/${kept[0].id}/restore`, { confirm: 'serveros-mc-mc-1' })).assertAccepted();
    matchArray(commandsSent().at(-1)!.command.job, { type: 'restore', snapshot: 'new-1', keep: 3 });

    (await actingAs(me).get(base + '/backups')).assertInertia((page) => page.where('machines.0.keep', 3).where('machines.0.canChooseKeep', true).etc());
});

test('a failed restore’s pre-restore snapshot never counts, so retrying it still finds the backup', async () => {
    config({ 'daemon.backup_keep_since': '0.1.1-pre.60' });
    const [workspace, machine, base] = await backupWorkspace();
    const me = await owner(workspace);
    await machine.forceFill({ daemon_version: '0.1.1-pre.60', backup_keep: 2 }).save();
    const a = await finishedBackup(machine, 'a');
    const b = await finishedBackup(machine, 'b');
    const restoreA = async (): Promise<DaemonJob> => {
        (await actingAs(me).postJson(base + `/backups/${a.id}/restore`, { confirm: 'serveros-mc-mc-1' })).assertAccepted();

        return DaemonJob.query().findOrFail((await fresh(a)).restore_job_id);
    };

    // The daemon keeps a failed restore's snapshot but leaves it uncounted,
    // and the panel doesn't list it, so A stays one of the 2 kept.
    for (const pre of ['pre-1', 'pre-2']) {
        await ingestJob(machine, await restoreA(), { state: 'failed', error: { phase: 'restore', message: `import failed; the data from before the restore is in pre-restore snapshot ${pre}` } });
        expect(await Backup.query().where('trigger', 'pre-restore').exists()).toBe(false);
        expect(await BackupRunner.make().cannotRestore(await fresh(a))).toBeNull();
    }

    const retry = await restoreA();
    await ingestJob(machine, retry, { state: 'running' });
    await ingestJob(machine, retry, { state: 'succeeded', result: { restored: 'a', pre_restore_snapshot: 'pre-3' } });
    for (const sent of commandsSent()) matchArray(sent.command.job, { type: 'restore', snapshot: 'a', keep: 2 });

    // Only the restore that worked counts: its snapshot and B are the 2 kept.
    const undo = await Backup.query().where('trigger', 'pre-restore').sole();
    expect(undo.snapshot).toBe('pre-3');
    expect(await BackupRunner.keptOnMachine(await fresh(machine), 'docker:mc')).toEqual([undo.id, b.id]);
    expect(await BackupRunner.make().cannotRestore(await fresh(b))).toBeNull();
    expect(await BackupRunner.make().cannotRestore(await fresh(a))).toContain('no longer kept on game-box');
});

test('a restore the machine can’t find says why, in the activity too', async () => {
    const [workspace, machine, base] = await backupWorkspace();
    const backup = await finishedBackup(machine, 'gone');
    (await actingAs(await owner(workspace)).postJson(base + `/backups/${backup.id}/restore`, { confirm: 'serveros-mc-mc-1' })).assertAccepted();

    await ingestJob(machine, await DaemonJob.query().findOrFail((await fresh(backup)).restore_job_id), {
        state: 'failed',
        error: { phase: 'restore', message: 'snapshot gone not found' },
    });

    const after = await fresh(backup);
    expect(after.restore_state).toBe('failed');
    expect(after.restore_error).toContain('no longer kept on game-box');
    expect(await Activity.query().where('action', 'backup.restore_failed').exists()).toBe(true);
});

test('only people who manage machines can restore, and only in their workspace', async () => {
    const [workspace, machine, base] = await backupWorkspace();
    const backup = await finishedBackup(machine, 'snap');
    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: 'viewer' });
    const other = await WorkspaceFactory.new().create();

    (await actingAs(viewer).postJson(base + `/backups/${backup.id}/restore`, { confirm: 'serveros-mc-mc-1' })).assertForbidden();
    (await actingAs(await owner(other)).postJson(other.url() + `/backups/${backup.id}/restore`, { confirm: 'serveros-mc-mc-1' })).assertNotFound();
    expect(commandsSent()).toEqual([]);
});

test('AI apps restore with the name typed back, and see what can be restored', async () => {
    const [workspace, machine] = await backupWorkspace();
    const backup = await finishedBackup(machine, 'snap');
    const key = await mcpKey(workspace);

    const listed = await mcpCall(workspace, key, 'list_backups');
    matchArray(((listed.data as Row).backups as Row[])[0], { canRestore: true, cannotRestore: null });

    expect((await mcpCall(workspace, key, 'restore_backup', { backup: backup.id })).text).toContain('pass confirm set to “serveros-mc-mc-1”');
    expect(commandsSent()).toEqual([]);

    const result = await mcpCall(workspace, key, 'restore_backup', { backup: backup.id, confirm: 'serveros-mc-mc-1' });
    expect(result.error).toBe(false);
    expect(commandsSent()[0].command.job.type).toBe('restore');
});

test('the Backups page sums up coverage, the last day and what each destination holds', async () => {
    const [workspace, machine, base] = await backupWorkspace();
    const destination = await s3Destination(workspace);
    await machine
        .forceFill({
            backup_destination_id: destination.id,
            backup_schedule: 'daily',
            inventory: {
                services: [{ key: 'docker:mc', name: 'serveros-mc-mc-1', kind: 'game_server', details: { managed: 'true', compose_project: 'serveros-mc' } }],
            },
        })
        .save();
    const idle = await onlineMachine(workspace, 'spare-box');
    const old = await finishedBackup(machine, 'snap-1', { backup_destination_id: destination.id, bytes: 1_000_000, restore_state: 'succeeded', restored_at: now().subDay() });
    await old.forceFill({ created_at: now().subDays(2) }).save();
    const failed = (await machine.backups().create({ service: 'docker:mc', service_name: 'serveros-mc-mc-1', trigger: 'scheduled', state: 'failed', backup_destination_id: destination.id })) as Backup;
    await failed.forceFill({ error: 'The bucket said no.', created_at: now().subHour() }).save();

    (await actingAs(await owner(workspace)).get(base + '/backups')).assertInertia((page) =>
        page
            .component('workspace/Backups')
            .where('summary.machines', 2)
            .where('summary.covered', 1)
            .where('summary.services', 1)
            .where('summary.stored', 1_000_000)
            .where('summary.restores', 1)
            .where('summary.succeededRate', 50)
            .where('summary.day.failed', 1)
            .where('summary.day.done', 0)
            .where('summary.day.shown.0.service', 'mc')
            .where('summary.day.shown.0.state', 'failed')
            .where('destinations.0.stored', 1_000_000)
            .where('destinations.0.machines', 1)
            .where('machines.0.name', 'game-box')
            .where('machines.0.lastRun.state', 'failed')
            .where('machines.0.lastRun.error', 'The bucket said no.')
            .where('machines.0.serviceList.0.key', 'docker:mc')
            .where('machines.0.serviceList.0.name', 'mc')
            .where('machines.0.serviceList.0.last.id', failed.id)
            .where('machines.0.serviceList.0.last.serviceName', 'serveros-mc-mc-1')
            .where('machines.1.name', 'spare-box')
            .where('machines.1.lastRun', null)
            .where('history.0.serviceLabel', 'mc')
            .etc(),
    );

    expect((await fresh(idle)).backup_destination_id).toBeNull();
});
