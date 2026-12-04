/** tests/Feature/BackupsTest.php */
import crypto from 'node:crypto';
import { expect, test } from 'vitest';
import { MoveMachines } from '@/server/actions/Machines/MoveMachines';
import { CURLOPT_RESOLVE, Http, type FakeValue, type HttpOptions, type Request as ClientRequest } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { app } from '@/server/laravel/container';
import { Activity } from '@/server/models/Activity';
import { Backup } from '@/server/models/Backup';
import { BackupDestination } from '@/server/models/BackupDestination';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { BackupRunner } from '@/server/support/Backups/BackupRunner';
import { S3Probe } from '@/server/support/Backups/S3Probe';
import { HostResolver } from '@/server/support/Monitors/HostResolver';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { artisan } from '@/server/console/kernel';
import { actingAs, config, matchArray, mcpCall, mcpKey, postJson, travel } from '@tests/harness';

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

    (
        await actingAs(await owner(workspace)).post(base + '/backup-destinations', {
            type: 's3',
            name: 'Worlds',
            endpoint: 's3.eu-west-2.amazonaws.com',
            region: 'eu-west-2',
            bucket: 'my-worlds',
            access_key: 'AKIA1',
            secret_key: 'wrong',
        })
    ).assertSessionHasErrors({ probe: 'Those keys were turned down. Check the access key and secret.' });

    expect(await BackupDestination.query().count()).toBe(0);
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
