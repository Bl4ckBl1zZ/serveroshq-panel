/** tests/Feature/Mcp/BackupLogToolsTest.php */
/* eslint-disable @typescript-eslint/no-explicit-any */
import crypto from 'node:crypto';
import { beforeEach, expect, test } from 'vitest';
import { Plan } from '@/server/enums/Plan';
import { Http } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { Scopes } from '@/server/mcp/Scopes';
import { Activity } from '@/server/models/Activity';
import { Backup } from '@/server/models/Backup';
import { BackupDestination } from '@/server/models/BackupDestination';
import { DaemonJob } from '@/server/models/DaemonJob';
import { LogEntry } from '@/server/models/LogEntry';
import { Machine } from '@/server/models/Machine';
import { McpToken } from '@/server/models/McpToken';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { LogIngest } from '@/server/support/Logs/LogIngest';
import { LogLevel } from '@/server/support/Logs/LogLevel';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { config, matchArray, mcpCall, mcpKey, mcpRequest, withToken } from '@tests/harness';

type Row = Record<string, unknown>;

beforeEach(() => {
    config({ 'mcp.groups': ['App\\Mcp\\Tools\\BackupTools', 'App\\Mcp\\Tools\\LogTools'] });
});

function backupLogGateway(): void {
    config({ 'daemon.commands_enabled': true, 'daemon.gateway_internal_url': 'http://127.0.0.1:8090', 'daemon.gateway_secret': 'test-gateway-secret' });
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202) });
}

async function backupLogMachine(workspace: Workspace, name = 'game-box', services: Row[] | null = null, online = true): Promise<Machine> {
    const machine = await MachineFactory.new()
        .for(workspace)
        .create({ name, ip_address: '203.0.113.' + crypto.randomInt(2, 251) });
    await machine
        .forceFill({
            uid: crypto.randomUUID(),
            last_seen_at: online ? now() : now().subHour(),
            inventory: {
                scanned_at: now().getTimestamp(),
                complete: true,
                listeners: [],
                services: services ?? [
                    { key: 'docker:mc', name: 'serveros-mc-mc-1', kind: 'game_server', manager: 'docker', status: 'running', ports: [25565], details: { managed: 'true' } },
                    { key: 'systemd:nginx.service', name: 'nginx.service', kind: 'web_server', manager: 'systemd', status: 'running', ports: [80], details: [] },
                ],
            },
        })
        .save();

    return machine;
}

async function backupLogSetup(plan: Plan = Plan.Pro): Promise<[Workspace, Machine, string]> {
    backupLogGateway();
    const workspace = await WorkspaceFactory.new().onPlan(plan).create({ name: 'Acme' });

    return [workspace, await backupLogMachine(workspace), await mcpKey(workspace)];
}

async function backupLogS3(workspace: Workspace, name = 'R2', status = 'ready'): Promise<BackupDestination> {
    const destination = new BackupDestination({
        name,
        type: 's3',
        settings: {
            endpoint: 'acc.r2.cloudflarestorage.com',
            region: 'auto',
            bucket: 'worlds',
            access_key: 'AKIA-LOOK-AWAY',
            secret_key: 'shh-very-secret',
            path_style: true,
            prefix: 'serveros',
        },
    });
    destination.workspace_id = workspace.id;
    destination.status = status;
    await destination.save();

    return destination;
}

async function backupLogViewer(workspace: Workspace): Promise<string> {
    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: 'viewer' });

    return mcpKey(workspace, viewer);
}

async function backupLogBackup(machine: Machine, attributes: Row = {}): Promise<Backup> {
    const backup = new Backup({
        backup_destination_id: attributes.backup_destination_id ?? null,
        service: attributes.service ?? 'docker:mc',
        service_name: attributes.service_name ?? 'serveros-mc-mc-1',
        trigger: attributes.trigger ?? 'scheduled',
        state: attributes.state ?? 'succeeded',
    });
    backup.machine_id = machine.id;
    const extra = Object.fromEntries(Object.entries(attributes).filter(([key]) => ['bytes', 'location', 'error', 'finished_at', 'created_at'].includes(key)));
    await backup.forceFill(extra).save();

    return backup;
}

async function backupLogLine(machine: Machine, message: string, overrides: Row = {}): Promise<LogEntry> {
    const entry = new LogEntry({
        machine_id: machine.id,
        service_key: 'docker:aaa',
        service: 'umami-umami-1',
        logged_at: now().getTimestampMs(),
        level: LogLevel.detect(message, null),
        stream: 'stdout',
        message,
        ...overrides,
    });
    await entry.save();

    return entry;
}

function backupLogCommands(): any[] {
    return Http.recorded()
        .map(([request]) => request)
        .filter((r) => r.url().endsWith('/commands'))
        .map((r) => r.data());
}

const owner = async (workspace: Workspace): Promise<User> => (await workspace.related<User>('owner'))!;
const data = (result: { data: unknown }): any => result.data;
const sorted = (values: unknown[]): unknown[] => [...values].map(String).sort();
const tools = async (workspace: Workspace, key: string): Promise<any[]> => (await mcpRequest(workspace, key, 'tools/list')).json('result.tools') as any[];

test('tools are listed by what the connection and role allow', async () => {
    const [workspace] = await backupLogSetup();

    const all = Object.fromEntries((await tools(workspace, await mcpKey(workspace))).map((t) => [t.name, t]));
    expect(sorted(Object.keys(all))).toEqual(sorted(['list_backups', 'list_backup_destinations', 'add_backup_destination', 'check_backup_destination', 'remove_backup_destination', 'run_backup', 'restore_backup', 'update_backup_settings', 'search_logs', 'get_log_stats']));
    expect(all.list_backups.annotations.readOnlyHint).toBe(true);
    matchArray(all.restore_backup.annotations, { readOnlyHint: false, destructiveHint: true });
    expect(all.restore_backup.inputSchema.required).toEqual(['backup', 'confirm']);
    expect(all.search_logs.annotations.readOnlyHint).toBe(true);
    matchArray(all.run_backup.annotations, { readOnlyHint: false, destructiveHint: false, idempotentHint: false });
    matchArray(all.update_backup_settings.annotations, { readOnlyHint: false, idempotentHint: true });
    expect(all.run_backup.inputSchema.required).toEqual(['machine']);

    const reading = ['list_backups', 'list_backup_destinations', 'search_logs', 'get_log_stats'];
    expect(sorted((await tools(workspace, await mcpKey(workspace, null, [Scopes.READ]))).map((t) => t.name))).toEqual(sorted(reading));
    expect(sorted((await tools(workspace, await backupLogViewer(workspace))).map((t) => t.name))).toEqual(sorted(reading));
});

test('update_backup_settings sets how many backups the machine keeps, once its daemon can', async () => {
    const [workspace, machine, key] = await backupLogSetup();
    await machine.forceFill({ backup_destination_id: (await backupLogS3(workspace)).id, backup_schedule: 'daily', daemon_version: '0.1.1-pre.53' }).save();
    const keeps = async () => (await machine.fresh())!.backup_keep;

    expect((await mcpCall(workspace, key, 'update_backup_settings', { machine: 'game-box', keep: 14 })).text).toContain(
        'game-box keeps the last 7 backups of each service. The number can’t be chosen yet.',
    );
    expect(await keeps()).toBe(7);

    config({ 'daemon.backup_keep_since': '0.1.1-pre.60' });
    expect((await mcpCall(workspace, key, 'update_backup_settings', { machine: 'game-box', keep: 14 })).text).toContain(
        'game-box keeps the last 7 backups of each service. Update its daemon to choose a different number.',
    );
    expect(await keeps()).toBe(7);

    config({ 'daemon.backup_keep_since': '0.1.1-pre.53' });
    expect((await mcpCall(workspace, key, 'update_backup_settings', { machine: 'game-box', keep: 91 })).text).toContain('Invalid arguments');

    const result = await mcpCall(workspace, key, 'update_backup_settings', { machine: 'game-box', keep: 14 });
    expect(result.error).toBe(false);
    expect(data(result).changed).toBe(true);
    matchArray(data(result).machine, { schedule: 'daily', keep: 14, canChooseKeep: true });
    expect(await keeps()).toBe(14);
    matchArray((await Activity.query().where('action', 'backups.schedule').sole()).meta, { keep: 14, keptBefore: 7, via: 'mcp' });
    expect(data(await mcpCall(workspace, key, 'update_backup_settings', { machine: 'game-box', keep: 14 })).changed).toBe(false);
    expect((await mcpCall(workspace, key, 'update_backup_settings', { machine: 'game-box', keep: 1 })).text).toContain('Invalid arguments');

    const [, apiKey] = await McpToken.issueKey(workspace, await owner(workspace), 'CI', [...Scopes.ALL], McpToken.API);
    (await withToken(apiKey).patchJson(`/api/v1/machines/${machine.id}/backup-settings`, { keep: 30 }))
        .assertOk()
        .assertJsonPath('data.machine.keep', 30)
        .assertJsonPath('data.changed', true);
    expect(await keeps()).toBe(30);

    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: 'viewer' });
    const [, viewerKey] = await McpToken.issueKey(workspace, viewer, 'viewer', [...Scopes.ALL], McpToken.API);
    (await withToken(viewerKey).patchJson(`/api/v1/machines/${machine.id}/backup-settings`, { keep: 3 })).assertForbidden();
    expect((await mcpCall(workspace, await backupLogViewer(workspace), 'update_backup_settings', { machine: 'game-box', keep: 3 })).error).toBe(true);
    expect(await keeps()).toBe(30);
});

test('update_backup_settings won’t keep fewer until each service has backed up since the daemon update', async () => {
    config({ 'daemon.backup_keep_since': '0.1.1-pre.60' });
    const [workspace, machine, key] = await backupLogSetup();
    await machine.forceFill({ backup_destination_id: (await backupLogS3(workspace)).id, backup_schedule: 'daily', daemon_version: '0.1.1-pre.60' }).save();
    const before = (await machine.backups().create({ service: 'docker:mc', service_name: 'serveros-mc-mc-1', trigger: 'manual', state: 'succeeded' })) as Backup;
    await before.forceFill({ snapshot: 'from-before', finished_at: now() }).save();
    const why = 'Back up serveros-mc-mc-1 once more before game-box keeps fewer.';

    expect((await mcpCall(workspace, key, 'update_backup_settings', { machine: 'game-box', keep: 3 })).text).toContain(why);
    expect(data(await mcpCall(workspace, key, 'list_backups', {})).machines[0].cannotKeepFewer).toContain(why);
    expect((await machine.fresh())!.backup_keep).toBe(7);

    const [, apiKey] = await McpToken.issueKey(workspace, await owner(workspace), 'CI', [...Scopes.ALL], McpToken.API);
    (await withToken(apiKey).patchJson(`/api/v1/machines/${machine.id}/backup-settings`, { keep: 3 }))
        .assertStatus(422)
        .assertJsonPath('error.message', (e: string) => e.includes(why));
    expect((await machine.fresh())!.backup_keep).toBe(7);
    expect(data(await mcpCall(workspace, key, 'update_backup_settings', { machine: 'game-box', keep: 30 })).changed).toBe(true);
});

test('list_backup_destinations shows where backups go, never the keys', async () => {
    const [workspace, machine, key] = await backupLogSetup();
    const r2 = await backupLogS3(workspace);
    const vault = await backupLogMachine(workspace, 'vault', []);
    const receiver = new BackupDestination({ name: 'Vault', type: 'machine', machine_id: vault.id });
    receiver.workspace_id = workspace.id;
    await receiver
        .forceFill({ private_key: 'PRIVATE-OPENSSH-KEY', public_key: 'ssh-ed25519 AAAApublic', host_key: 'ssh-ed25519 AAAAhost', status: 'failed', status_message: 'Port 22 is closed.' })
        .save();
    await machine.forceFill({ backup_destination_id: r2.id, backup_schedule: 'daily' }).save();
    await backupLogBackup(machine, { backup_destination_id: r2.id, state: 'failed', error: 'disk full' });
    const latest = await backupLogBackup(machine, { backup_destination_id: r2.id, state: 'succeeded', bytes: 2048 });
    await backupLogS3(await WorkspaceFactory.new().create(), 'Theirs');

    const result = await mcpCall(workspace, key, 'list_backup_destinations');

    expect(result.error).toBe(false);
    expect(data(result).count).toBe(2);
    expect(data(result).destinations.map((d: Row) => d.name)).toEqual(['R2', 'Vault']);
    const [s3, sftp] = data(result).destinations;
    matchArray(s3, {
        id: r2.id,
        type: 's3',
        where: 's3://worlds/serveros',
        status: 'ready',
        machineCount: 1,
        machines: [{ id: machine.id, name: 'game-box', schedule: 'daily' }],
        receivingMachine: null,
    });
    matchArray(s3.lastBackup, { id: latest.id, state: 'succeeded', machine: 'game-box' });
    matchArray(sftp, {
        type: 'machine',
        where: 'vault',
        status: 'failed',
        statusMessage: 'Port 22 is closed.',
        receivingMachine: { id: vault.id, name: 'vault' },
        machines: [],
        lastBackup: null,
    });

    for (const secret of ['AKIA-LOOK-AWAY', 'shh-very-secret', 'acc.r2.cloudflarestorage.com', 'PRIVATE-OPENSSH-KEY', 'AAAApublic', 'AAAAhost', 'Theirs']) {
        expect(result.text).not.toContain(secret);
    }
});

test('update_backup_settings picks a destination and schedule as the Backups page does', async () => {
    const [workspace, machine, key] = await backupLogSetup();
    const r2 = await backupLogS3(workspace);
    const b2 = await backupLogS3(workspace, 'B2');
    const call = (args: Row) => mcpCall(workspace, key, 'update_backup_settings', args);

    expect((await call({ machine: 'game-box', schedule: 'daily' })).text).toContain('Choose where its backups go first.');
    expect((await call({ machine: 'game-box' })).text).toContain('Say what to change');
    expect((await call({ machine: 'game-box', schedule: 'hourly' })).text).toContain('Invalid arguments');

    const first = await call({ machine: 'game-box', destination: 'r2' });
    expect(first.error).toBe(false);
    expect(data(first).changed).toBe(true);
    matchArray(data(first).machine, {
        id: machine.id,
        schedule: 'daily',
        canBackUpNow: true,
        unavailable: null,
        backupableServices: 1,
        destination: { id: r2.id, name: 'R2', type: 's3', status: 'ready' },
    });
    const saved = (await machine.fresh())!;
    expect({ backup_destination_id: saved.backup_destination_id, backup_schedule: saved.backup_schedule }).toEqual({ backup_destination_id: r2.id, backup_schedule: 'daily' });
    const activity = await Activity.query().where('action', 'backups.schedule').sole();
    expect(activity.subject).toBe('game-box');
    expect(activity.user_id).toBe((await owner(workspace)).id);
    expect(activity.machine_id).toBe(machine.id);
    matchArray(activity.meta, { schedule: 'daily', destination: 'R2', via: 'mcp' });

    const again = await call({ machine: String(machine.id), destination: String(r2.id), schedule: 'daily' });
    expect(data(again).changed).toBe(false);
    expect(await Activity.query().where('action', 'backups.schedule').count()).toBe(1);

    expect(data(await call({ machine: 'game-box', schedule: 'weekly' })).machine.destination.id).toBe(r2.id);
    matchArray(data(await call({ machine: 'game-box', destination: 'B2' })).machine, { schedule: 'weekly', destination: { id: b2.id, name: 'B2', type: 's3', status: 'ready' } });

    const self = new BackupDestination({ name: 'Itself', type: 'machine', machine_id: machine.id });
    self.workspace_id = workspace.id;
    await self.save();
    const theirs = await backupLogS3(await WorkspaceFactory.new().create(), 'Elsewhere');
    expect((await call({ machine: 'game-box', destination: 'Itself' })).text).toContain("A machine can't keep its own backups");
    expect((await call({ machine: 'game-box', destination: String(theirs.id) })).text).toContain('No backup destination');
    expect((await call({ machine: 'game-box', destination: 'Elsewhere' })).text).toContain('There are: B2, Itself, R2.');
    expect((await machine.fresh())!.backup_destination_id).toBe(b2.id);

    const none = await call({ machine: 'game-box', destination: 'none' });
    matchArray(data(none).machine, { schedule: 'off', destination: null, canBackUpNow: false, unavailable: 'Choose where its backups go first.' });
    matchArray((await Activity.query().where('action', 'backups.schedule').latest('id').first())!.meta, { schedule: 'off', destination: null });

    const pending = await backupLogS3(workspace, 'Pending', 'setting_up');
    const set = await call({ machine: 'game-box', destination: 'Pending', schedule: 'off' });
    expect(data(set).note).toContain("Pending isn't ready yet");
    matchArray(data(set).machine, { schedule: 'off', canBackUpNow: false, unavailable: "Pending isn't ready yet." });
    expect((await machine.fresh())!.backup_destination_id).toBe(pending.id);
});

test('update_backup_settings needs a role that manages machines and a connection that may change things', async () => {
    const [workspace, machine, key] = await backupLogSetup();
    await backupLogS3(workspace);
    const theirs = await backupLogMachine(await WorkspaceFactory.new().create(), 'theirs');

    expect((await mcpCall(workspace, await backupLogViewer(workspace), 'update_backup_settings', { machine: 'game-box', destination: 'R2' })).text).toContain('doesn’t allow that');
    expect((await mcpCall(workspace, await mcpKey(workspace, null, [Scopes.READ]), 'update_backup_settings', { machine: 'game-box', destination: 'R2' })).text).toContain('read-only');
    expect((await mcpCall(workspace, key, 'update_backup_settings', { machine: String(theirs.id), destination: 'R2' })).text).toContain('No machine');
    expect((await machine.fresh())!.backup_destination_id).toBeNull();
    expect((await theirs.fresh())!.backup_destination_id).toBeNull();
    expect(await Activity.query().count()).toBe(0);
});

test('run_backup backs up the managed services like Back up now', async () => {
    const [workspace, machine, key] = await backupLogSetup();

    expect((await mcpCall(workspace, key, 'run_backup', { machine: 'game-box' })).text).toContain('Couldn’t back up game-box: Choose where its backups go first.');
    expect(await Backup.query().count()).toBe(0);

    const r2 = await backupLogS3(workspace);
    await machine.forceFill({ backup_destination_id: r2.id }).save();

    const result = await mcpCall(workspace, key, 'run_backup', { machine: 'game-box' });
    expect(result.error).toBe(false);
    matchArray(data(result), { machine: { id: machine.id, name: 'game-box' }, started: 1, finished: false });
    expect(data(result).backups).toHaveLength(1);
    matchArray(data(result).backups[0], {
        service: 'docker:mc',
        serviceName: 'serveros-mc-mc-1',
        trigger: 'manual',
        state: 'queued',
        status: 'Queued',
        destination: { id: r2.id, name: 'R2' },
    });
    matchArray(data(result).jobs[0], { kind: 'backup_to', state: 'queued', service: 'docker:mc', machineId: machine.id });
    expect(result.text).not.toContain('shh-very-secret');

    const backup = await Backup.query().sole();
    expect(backup.daemon_job_id).toBe(data(result).jobs[0].id);
    expect((await DaemonJob.query().findOrFail(backup.daemon_job_id)).user_id).toBe((await owner(workspace)).id);

    const sent = backupLogCommands();
    expect(sent).toHaveLength(1);
    matchArray(sent[0].command.job, { type: 'backup_to', service: 'docker:mc', reason: 'manual', prefix: `serveros/${workspace.slug}/game-box` });

    const activity = await Activity.query().where('action', 'backup.run').sole();
    expect(activity.subject).toBe('game-box');
    expect(activity.machine_id).toBe(machine.id);
    matchArray(activity.meta, { services: 1, via: 'mcp' });

    const bare = await backupLogMachine(workspace, 'bare', []);
    await bare.forceFill({ backup_destination_id: r2.id }).save();
    const asleep = await backupLogMachine(workspace, 'asleep', null, false);
    await asleep.forceFill({ backup_destination_id: r2.id }).save();
    const theirs = await backupLogMachine(await WorkspaceFactory.new().create(), 'theirs');

    expect((await mcpCall(workspace, key, 'run_backup', { machine: 'bare' })).text).toContain('Nothing on it is managed by ServerOS yet.');
    expect((await mcpCall(workspace, key, 'run_backup', { machine: 'asleep' })).text).toContain('asleep is offline');
    expect((await mcpCall(workspace, key, 'run_backup', { machine: String(theirs.id) })).text).toContain('No machine');
    expect(await Backup.query().count()).toBe(1);

    expect((await mcpCall(workspace, await backupLogViewer(workspace), 'run_backup', { machine: 'game-box' })).text).toContain('doesn’t allow that');
    expect((await mcpCall(workspace, await mcpKey(workspace, null, [Scopes.READ]), 'run_backup', { machine: 'game-box' })).text).toContain('read-only');
    expect(await Backup.query().count()).toBe(1);
});

test('run_backup waits for the backups when asked', async () => {
    const [workspace, machine, key] = await backupLogSetup();
    await machine.forceFill({ backup_destination_id: (await backupLogS3(workspace)).id }).save();

    const started = performance.now();
    const result = await mcpCall(workspace, key, 'run_backup', { machine: 'game-box', wait: 1 });

    expect(performance.now() - started).toBeGreaterThan(900);
    expect(data(result).finished).toBe(false);
    expect((await mcpCall(workspace, key, 'run_backup', { machine: 'game-box', wait: 60 })).text).toContain('Invalid arguments');
});

test('run_backup reports backups the server couldn’t be sent, as failed', async () => {
    Http.fake({ '127.0.0.1:8090/*': Http.response('', 404) });
    const [workspace, machine, key] = await backupLogSetup();
    Http.fake({ '127.0.0.1:8090/*': Http.response('', 404) });
    await machine.forceFill({ backup_destination_id: (await backupLogS3(workspace)).id }).save();

    const result = await mcpCall(workspace, key, 'run_backup', { machine: 'game-box' });

    expect(result.error).toBe(false);
    matchArray(data(result), { started: 0, finished: true, jobs: [] });
    expect(data(result).note).toContain('No backup could be sent');
    matchArray(data(result).backups[0], { state: 'failed', error: 'The daemon is offline. Reconnect it before deploying.', jobId: null });
    matchArray((await Activity.query().where('action', 'backup.run').sole()).meta, { services: 0, via: 'mcp' });
});

test('run_backup with @all backs up every machine that can be and says why others were skipped', async () => {
    const [workspace, machine, key] = await backupLogSetup();
    const r2 = await backupLogS3(workspace);
    await machine.forceFill({ backup_destination_id: r2.id }).save();
    const db = await backupLogMachine(workspace, 'db-1', [
        { key: 'docker:pg', name: 'serveros-pg-postgres-1', kind: 'database', status: 'running', ports: [], details: { managed: 'true' } },
        { key: 'docker:redis', name: 'serveros-redis-redis-1', kind: 'database', status: 'running', ports: [], details: { managed: 'true' } },
    ]);
    await db.forceFill({ backup_destination_id: r2.id }).save();
    const asleep = await backupLogMachine(workspace, 'asleep', null, false);
    await asleep.forceFill({ backup_destination_id: r2.id }).save();
    await backupLogMachine(workspace, 'unset');
    const theirs = await backupLogMachine(await WorkspaceFactory.new().create(), 'theirs');
    await theirs.forceFill({ backup_destination_id: (await backupLogS3((await theirs.related<Workspace>('workspace'))!)).id }).save();

    const result = await mcpCall(workspace, key, 'run_backup', { machine: '@all' });

    expect(result.error).toBe(false);
    expect(data(result).started).toBe(3);
    expect(data(result).machines).toEqual([
        { id: db.id, name: 'db-1', services: 2 },
        { id: machine.id, name: 'game-box', services: 1 },
    ]);
    expect(data(result).skipped).toHaveLength(2);
    matchArray(data(result).skipped[0], { name: 'asleep' });
    expect(data(result).skipped[0].reason).toContain('asleep is offline');
    expect(data(result).skipped[1]).toEqual({ id: await Machine.query().where('name', 'unset').value('id'), name: 'unset', reason: 'Choose where its backups go first.' });
    expect(data(result).backups).toHaveLength(3);
    expect(data(result).jobs).toHaveLength(3);
    expect(await Backup.query().where('machine_id', theirs.id).exists()).toBe(false);
    expect([...new Set(await Backup.query().pluck('trigger'))]).toEqual(['manual']);
    expect(sorted(await Activity.query().where('action', 'backup.run').pluck('subject'))).toEqual(['db-1', 'game-box']);

    const [other, , otherKey] = await backupLogSetup();
    const nothing = await mcpCall(other, otherKey, 'run_backup', { machine: '@all' });
    expect(nothing.error).toBe(true);
    expect(nothing.text).toContain('No machine could be backed up.');
    expect(nothing.text).toContain('game-box: Choose where its backups go first.');

    const empty = await WorkspaceFactory.new().create();
    expect((await mcpCall(empty, await mcpKey(empty), 'run_backup', { machine: '@all' })).text).toContain('Connect a machine first.');
});

test('list_backups shows the history newest first with filters and a cursor', async () => {
    const [workspace, machine, key] = await backupLogSetup();
    const r2 = await backupLogS3(workspace);
    const b2 = await backupLogS3(workspace, 'B2');
    await machine.forceFill({ backup_destination_id: r2.id, backup_schedule: 'daily', last_backup_at: now().subHour() }).save();
    const db = await backupLogMachine(workspace, 'db-1', []);

    const old = await backupLogBackup(machine, {
        backup_destination_id: r2.id,
        state: 'succeeded',
        bytes: 5 * 1024 * 1024,
        location: 's3://worlds/serveros/acme/game-box/1',
        created_at: now().subDays(3),
        finished_at: now().subDays(3).addMinutes(2),
    });
    const failed = await backupLogBackup(machine, { backup_destination_id: r2.id, state: 'failed', error: 'The bucket is full.', trigger: 'manual', created_at: now().subDay(), finished_at: now().subDay() });
    const dbBackup = await backupLogBackup(db, { backup_destination_id: b2.id, service: 'docker:pg', service_name: 'serveros-pg-postgres-1', state: 'running', trigger: 'workflow' });
    await backupLogBackup(await backupLogMachine(await WorkspaceFactory.new().create(), 'theirs'), { service_name: 'not-mine' });

    const all = await mcpCall(workspace, key, 'list_backups');
    expect(all.error).toBe(false);
    expect(data(all).backups.map((b: Row) => b.id)).toEqual([dbBackup.id, failed.id, old.id]);
    matchArray(data(all), { count: 3, hasMore: false, nextCursor: null, url: workspace.url() + '/backups' });
    expect(all.text).not.toContain('not-mine');
    matchArray(data(all).backups[2], {
        machine: { id: machine.id, name: 'game-box' },
        service: 'docker:mc',
        state: 'succeeded',
        status: 'Done',
        bytes: 5 * 1024 * 1024,
        size: '5 MB',
        destination: { id: r2.id, name: 'R2' },
        seconds: 120,
        location: 's3://worlds/serveros/acme/game-box/1',
        trigger: 'scheduled',
    });
    matchArray(data(all).backups[1], { state: 'failed', error: 'The bucket is full.', trigger: 'manual' });

    expect(data(all).machines.map((m: Row) => m.name)).toEqual(['db-1', 'game-box']);
    matchArray(data(all).machines[1], {
        schedule: 'daily',
        status: 'online',
        backupableServices: 1,
        canBackUpNow: true,
        destination: { id: r2.id, name: 'R2', type: 's3', status: 'ready' },
    });
    matchArray(data(all).machines[0], { schedule: 'off', destination: null, canBackUpNow: false, unavailable: 'Choose where its backups go first.' });

    const ids = async (args: Row) => data(await mcpCall(workspace, key, 'list_backups', args)).backups.map((b: Row) => b.id);
    expect(await ids({ machine: 'db-1' })).toEqual([dbBackup.id]);
    expect(await ids({ state: 'failed' })).toEqual([failed.id]);
    expect(await ids({ trigger: 'workflow' })).toEqual([dbBackup.id]);
    expect(await ids({ service: 'serveros-pg-postgres-1' })).toEqual([dbBackup.id]);
    expect(await ids({ service: 'docker:mc' })).toEqual([failed.id, old.id]);
    expect(await ids({ destination: 'b2' })).toEqual([dbBackup.id]);
    expect(await ids({ since: now().subDays(2).toIso8601String() })).toEqual([dbBackup.id, failed.id]);
    expect(await ids({ until: now().subDays(2).toDateString() })).toEqual([old.id]);

    const machineOnly = await mcpCall(workspace, key, 'list_backups', { machine: 'game-box' });
    expect(data(machineOnly).machines.map((m: Row) => m.name)).toEqual(['game-box']);

    const page = await mcpCall(workspace, key, 'list_backups', { limit: 2 });
    matchArray(data(page), { count: 2, hasMore: true, nextCursor: failed.id });
    const next = await mcpCall(workspace, key, 'list_backups', { limit: 2, before: data(page).nextCursor });
    expect(data(next).backups.map((b: Row) => b.id)).toEqual([old.id]);
    expect(data(next).hasMore).toBe(false);
    expect(data(next)).not.toHaveProperty('machines');

    expect((await mcpCall(workspace, key, 'list_backups', { state: 'exploded' })).text).toContain('Invalid arguments');
    expect((await mcpCall(workspace, key, 'list_backups', { limit: 500 })).error).toBe(true);
    expect((await mcpCall(workspace, key, 'list_backups', { since: 'not a time' })).text).toContain('isn’t a time');
    expect((await mcpCall(workspace, key, 'list_backups', { since: '2026-05-02', until: '2026-05-01' })).text).toContain('since is after until');
    expect((await mcpCall(workspace, key, 'list_backups', { machine: 'theirs' })).text).toContain('No machine');
    expect(data(await mcpCall(workspace, await backupLogViewer(workspace), 'list_backups')).count).toBe(3);
});

test('search_logs returns the newest lines that match, in order, like the Logs page', async () => {
    const [workspace, machine, key] = await backupLogSetup();
    const web = await backupLogMachine(workspace, 'web-1', [{ key: 'docker:aaa', name: 'umami-umami-1', kind: 'app', manager: 'docker', status: 'running', ports: [] }]);
    await LogIngest.store(web, {
        lines: [
            { service: 'docker:aaa', name: 'umami-umami-1', line: 'GET /health 200' },
            { service: 'docker:aaa', name: 'umami-umami-1', line: 'ERROR payment failed for order 42', stream: 'stderr' },
            { service: 'docker:aaa', name: 'umami-umami-1', line: 'WARN retrying payment' },
        ],
    });
    await LogIngest.store(machine, {
        lines: [
            { service: 'systemd:nginx.service', name: 'nginx.service', priority: 3, stream: 'journal', line: 'payment upstream down' },
            { service: 'systemd:nginx.service', name: 'nginx.service', priority: 7, stream: 'journal', line: 'debug noise' },
        ],
    });
    await backupLogLine(await backupLogMachine(await WorkspaceFactory.new().create(), 'theirs'), 'ERROR not yours');

    const all = await mcpCall(workspace, key, 'search_logs');
    expect(all.error).toBe(false);
    expect(data(all).entries.map((e: Row) => e.message)).toEqual(['GET /health 200', 'ERROR payment failed for order 42', 'WARN retrying payment', 'payment upstream down', 'debug noise']);
    matchArray(data(all), { count: 5, more: false, retentionDays: 14, note: null, url: workspace.url() + '/logs' });
    expect(all.text).not.toContain('not yours');
    matchArray(data(all).entries[1], {
        machine: { id: web.id, name: 'web-1' },
        service: 'umami-umami-1',
        serviceLabel: 'Umami',
        serviceKey: 'docker:aaa',
        level: 'error',
        stream: 'stderr',
    });
    expect(data(all).entries[1].time).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
    matchArray(data(all).entries[3], { machine: { id: machine.id, name: 'game-box' }, serviceLabel: 'Nginx', level: 'error', stream: 'journal' });

    const messages = async (args: Row) => data(await mcpCall(workspace, key, 'search_logs', args)).entries.map((e: Row) => e.message);
    expect(await messages({ level: 'error' })).toEqual(['ERROR payment failed for order 42', 'payment upstream down']);
    expect(await messages({ level: 'warn' })).toEqual(['ERROR payment failed for order 42', 'WARN retrying payment', 'payment upstream down']);
    expect(await messages({ level: 'info' })).toHaveLength(4);
    expect(await messages({ q: 'PAYMENT' })).toHaveLength(3);
    expect(await messages({ q: 'payment', service: 'umami-umami-1' })).toEqual(['ERROR payment failed for order 42', 'WARN retrying payment']);
    expect(await messages({ service: 'Umami', level: 'warn' })).toEqual(['ERROR payment failed for order 42', 'WARN retrying payment']);
    expect(await messages({ service: 'systemd:nginx.service' })).toEqual(['payment upstream down', 'debug noise']);
    expect(await messages({ machine: 'game-box' })).toEqual(['payment upstream down', 'debug noise']);
    expect(await messages({ machine: 'game-box', service: 'nginx' })).toEqual(['payment upstream down', 'debug noise']);

    const filtered = await mcpCall(workspace, key, 'search_logs', { machine: 'web-1', service: 'umami', level: 'error', q: 'payment' });
    matchArray(data(filtered).filters, {
        machine: { id: web.id, name: 'web-1' },
        service: { asked: 'umami', matches: ['umami', 'umami-umami-1'] },
        level: 'error',
        q: 'payment',
    });
    expect(data(filtered).url).toBe(workspace.url() + '/logs?machine=' + web.id + '&level=error&q=payment');

    const unknown = await mcpCall(workspace, key, 'search_logs', { service: 'postgres' });
    expect(unknown.error).toBe(true);
    expect(unknown.text).toContain('No lines from a service “postgres”');
    expect(unknown.text).toContain('Umami (umami-umami-1)');

    expect((await mcpCall(workspace, key, 'search_logs', { machine: 'theirs' })).text).toContain('No machine');
    expect((await mcpCall(workspace, key, 'search_logs', { level: 'fatal' })).text).toContain('Invalid arguments');
    expect((await mcpCall(workspace, key, 'search_logs', { limit: 501 })).error).toBe(true);
    expect((await mcpCall(workspace, key, 'search_logs', { before: 5, after: 1 })).text).toContain('one of before, after and around');
    expect(data(await mcpCall(workspace, await backupLogViewer(workspace), 'search_logs')).count).toBe(5);
    expect(data(await mcpCall(workspace, await mcpKey(workspace, null, [Scopes.READ]), 'search_logs')).count).toBe(5);
});

test('search_logs filters by time, given as ISO 8601 or how long ago', async () => {
    const [workspace, machine, key] = await backupLogSetup();
    await backupLogLine(machine, 'two days ago', { logged_at: now().subDays(2).getTimestampMs() });
    await backupLogLine(machine, 'two hours ago', { logged_at: now().subHours(2).getTimestampMs() });
    await backupLogLine(machine, 'just now');

    const messages = async (args: Row) => data(await mcpCall(workspace, key, 'search_logs', args)).entries.map((e: Row) => e.message);
    expect(await messages({ since: '15m' })).toEqual(['just now']);
    expect(await messages({ since: '6h' })).toEqual(['two hours ago', 'just now']);
    expect(await messages({ since: '7d', until: '1h' })).toEqual(['two days ago', 'two hours ago']);
    expect(await messages({ until: now().subDay().toIso8601String() })).toEqual(['two days ago']);
    expect(await messages({ since: now().subDays(3).toDateString(), until: now().subDays(2).toDateString() })).toEqual(['two days ago']);
    expect((await mcpCall(workspace, key, 'search_logs', { since: 'whenever' })).text).toContain('isn’t a time');
    expect((await mcpCall(workspace, key, 'search_logs', { since: '1h', until: '2h' })).text).toContain('since is after until');
});

test('search_logs reads JSON lines by their message and cuts long ones', async () => {
    const [workspace, machine, key] = await backupLogSetup();
    await backupLogLine(machine, '{"level":"error","ts":1730000000,"logger":"http.log.access","msg":"handled request","status":502,"request":{"uri":"/api"}}', {
        service: 'caddy',
        service_key: 'docker:caddy',
    });
    await backupLogLine(machine, '{"msg": 42, "note": "not a message"}');
    await backupLogLine(machine, 'x'.repeat(3000));

    const entries = data(await mcpCall(workspace, key, 'search_logs')).entries;
    matchArray(entries[0], {
        message: 'handled request',
        structured: true,
        logger: 'http.log.access',
        level: 'error',
        fields: { status: 502, request: { uri: '/api' } },
    });
    expect(entries[1].message).toBe('{"msg": 42, "note": "not a message"}');
    expect(entries[1]).not.toHaveProperty('structured');
    expect(Array.from(entries[2].message as string).length).toBe(2001);
    expect(entries[2].truncated).toBe(true);

    const long = data(await mcpCall(workspace, key, 'search_logs', { maxChars: 5000 })).entries[2];
    expect(Array.from(long.message as string).length).toBe(3000);
    expect(long).not.toHaveProperty('truncated');
});

test('search_logs reads the first literal matches after the cursor', async () => {
    const [workspace, machine, key] = await backupLogSetup();
    for (const message of ['50%_off first', '50xxoff', '50%_off last']) await backupLogLine(machine, message);
    const found = data(await mcpCall(workspace, key, 'search_logs', { q: '50%_off', after: 0, limit: 1 }));
    expect(found.entries.map((e: Row) => e.message)).toEqual(['50%_off first']);
    expect(found.more).toBe(true);
});

test('search_logs pages back, follows forward and opens a line in context', async () => {
    const [workspace, machine, key] = await backupLogSetup();
    for (let i = 1; i <= 7; i++) {
        await backupLogLine(machine, `line ${i}`);
    }
    await backupLogLine(machine, 'elsewhere', { service: 'nginx.service', service_key: 'systemd:nginx.service' });
    const ids = (await LogEntry.query().orderBy('id').pluck('id')) as number[];

    const latest = await mcpCall(workspace, key, 'search_logs', { limit: 3, service: 'umami-umami-1' });
    expect(data(latest).entries.map((e: Row) => e.message)).toEqual(['line 5', 'line 6', 'line 7']);
    matchArray(data(latest), { more: true, olderCursor: ids[4], newerCursor: ids[6] });

    const older = await mcpCall(workspace, key, 'search_logs', { limit: 3, service: 'umami-umami-1', before: data(latest).olderCursor });
    expect(data(older).entries.map((e: Row) => e.message)).toEqual(['line 2', 'line 3', 'line 4']);
    expect(data(older).more).toBe(true);
    const oldest = await mcpCall(workspace, key, 'search_logs', { limit: 3, service: 'umami-umami-1', before: data(older).olderCursor });
    expect(data(oldest).entries.map((e: Row) => e.message)).toEqual(['line 1']);
    expect(data(oldest).more).toBe(false);

    const after = await mcpCall(workspace, key, 'search_logs', { limit: 2, after: ids[1] });
    expect(data(after).entries.map((e: Row) => e.message)).toEqual(['line 3', 'line 4']);
    matchArray(data(after), { more: true, newerCursor: ids[3] });
    const caughtUp = await mcpCall(workspace, key, 'search_logs', { after: ids[7] });
    matchArray(data(caughtUp), { count: 0, more: false, newerCursor: ids[7] });
    expect(data(caughtUp).note).toContain('Nothing new');

    const around = await mcpCall(workspace, key, 'search_logs', { around: ids[3], q: 'nothing-matches' });
    expect(data(around).anchor).toBe(ids[3]);
    expect(data(around).entries.map((e: Row) => e.message)).toEqual(['line 1', 'line 2', 'line 3', 'line 4', 'line 5', 'line 6', 'line 7']);

    const theirs = await backupLogLine(await backupLogMachine(await WorkspaceFactory.new().create(), 'theirs'), 'not yours');
    expect((await mcpCall(workspace, key, 'search_logs', { around: theirs.id })).text).toContain(`No log line #${theirs.id}`);
});

test('search_logs says why nothing came back', async () => {
    const empty = await WorkspaceFactory.new().create();
    expect(data(await mcpCall(empty, await mcpKey(empty), 'search_logs')).note).toContain('connect a machine');

    const [workspace, machine, key] = await backupLogSetup();
    const quiet = await mcpCall(workspace, key, 'search_logs');
    matchArray(data(quiet), { count: 0, newerCursor: 0 });
    expect(data(quiet).note).toContain('Waiting for lines');

    await backupLogLine(machine, 'hello');
    expect(data(await mcpCall(workspace, key, 'search_logs', { q: 'goodbye' })).note).toContain('No lines match');
});

test('get_log_stats counts lines by level, service and time', async () => {
    const [workspace, machine, key] = await backupLogSetup();
    const web = await backupLogMachine(workspace, 'web-1', []);
    await backupLogLine(web, 'ERROR one');
    await backupLogLine(web, 'ERROR two', { logged_at: now().subHours(3).getTimestampMs() });
    await backupLogLine(web, 'WARN slow');
    await backupLogLine(web, 'fine');
    await backupLogLine(machine, 'all good', { service: 'nginx.service', service_key: 'systemd:nginx.service' });
    await backupLogLine(machine, 'all good again', { service: 'nginx.service', service_key: 'systemd:nginx.service' });
    await backupLogLine(machine, 'debug', { service: 'nginx.service', service_key: 'systemd:nginx.service', level: 'debug' });
    await backupLogLine(machine, 'ERROR long ago', { logged_at: now().subDays(2).subHours(12).getTimestampMs() });
    await backupLogLine(await backupLogMachine(await WorkspaceFactory.new().create(), 'theirs'), 'ERROR not yours');

    const stats = await mcpCall(workspace, key, 'get_log_stats');
    expect(stats.error).toBe(false);
    matchArray(data(stats), { total: 7, byLevel: { error: 2, warn: 1, info: 3, debug: 1 }, servicesTotal: 2, retentionDays: 14 });
    matchArray(data(stats).services[0], {
        machine: { id: web.id, name: 'web-1' },
        service: 'umami-umami-1',
        label: 'Umami',
        lines: 4,
        error: 2,
        warn: 1,
        info: 1,
        debug: 0,
    });
    expect(data(stats).services[0].lastErrorAt).not.toBeNull();
    matchArray(data(stats).services[1], { service: 'nginx.service', lines: 3, error: 0, lastErrorAt: null });
    expect(data(stats).machines).toEqual([
        { id: web.id, name: 'web-1', lines: 4, error: 2, warn: 1 },
        { id: machine.id, name: 'game-box', lines: 3, error: 0, warn: 0 },
    ]);

    const timeline = data(stats).timeline;
    const sum = (field: string) => (timeline.buckets as Row[]).reduce((total, bucket) => total + Number(bucket[field]), 0);
    expect(timeline.bucketMinutes).toBe(60);
    expect(timeline.buckets.length).toBeGreaterThanOrEqual(24);
    expect(sum('lines')).toBe(7);
    expect(sum('error')).toBe(2);
    expect(sum('warn')).toBe(1);

    expect(data(await mcpCall(workspace, key, 'get_log_stats', { since: '7d' })).total).toBe(8);
    expect(data(await mcpCall(workspace, key, 'get_log_stats', { since: '1h' })).timeline.bucketMinutes).toBe(5);
    matchArray(data(await mcpCall(workspace, key, 'get_log_stats', { machine: 'web-1', level: 'warn' })), { total: 3, byLevel: { error: 2, warn: 1, info: 0, debug: 0 } });
    expect(data(await mcpCall(workspace, key, 'get_log_stats', { service: 'nginx' })).total).toBe(3);
    expect(data(await mcpCall(workspace, key, 'get_log_stats', { until: now().subDays(2).toIso8601String() })).total).toBe(1);
    expect(data(await mcpCall(workspace, key, 'get_log_stats', { top: 1 })).services).toHaveLength(1);
    expect((await mcpCall(workspace, key, 'get_log_stats', { machine: 'theirs' })).text).toContain('No machine');
    expect(data(await mcpCall(workspace, await backupLogViewer(workspace), 'get_log_stats')).total).toBe(7);
});
