/** tests/Feature/AppRollbackTest.php */
import crypto from 'node:crypto';
import { expect, test } from 'vitest';
import { AppVersionController } from '@/server/http/controllers/AppVersionController';
import { now } from '@/server/laravel/clock';
import { Str } from '@/server/laravel/str';
import type { Carbon } from '@/server/laravel/carbon';
import { Activity } from '@/server/models/Activity';
import { Backup } from '@/server/models/Backup';
import { DaemonJob } from '@/server/models/DaemonJob';
import { DeploySource } from '@/server/models/DeploySource';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { ActivityLine } from '@/server/support/Activity/ActivityLine';
import { BackupRunner } from '@/server/support/Backups/BackupRunner';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { AppDatabase } from '@/server/support/Deploys/AppDatabase';
import { AppReleases } from '@/server/support/Deploys/AppReleases';
import { AppVersions } from '@/server/support/Deploys/AppVersions';
import { Placement } from '@/server/support/Projects/Placement';
import { MachineFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, matchArray, mcpCall, mcpKey } from '@tests/harness';
import { fakeGateway, ownerOf, sentJobs as rollbackCommands } from './AppsDeploy.helpers';

type Bag = Record<string, unknown>;

const ROLLBACK_OLD = 'aaaaaaaaaaaa1111111111111111111111111111';
const ROLLBACK_NEW = 'bbbbbbbbbbbb2222222222222222222222222222';

async function rollbackSetup(snapshot = true): Promise<[Workspace, Machine, string]> {
    fakeGateway();

    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1' });
    await machine
        .forceFill({
            uid: crypto.randomUUID(),
            last_seen_at: now(),
            inventory: {
                services: [
                    { key: 'docker:old', name: 'serveros-shop-aaaaaaaaaaaa', kind: 'app', status: 'stopped', details: { managed: 'true', backup: 'tar' } },
                    { key: 'docker:new', name: 'serveros-shop-bbbbbbbbbbbb', kind: 'app', status: 'running', details: { managed: 'true', backup: 'tar' } },
                ],
            },
        })
        .save();

    await rollbackDeploy(machine, ROLLBACK_OLD, [], now().subDay());
    const second = await rollbackDeploy(
        machine,
        ROLLBACK_NEW,
        snapshot ? [{ service: 'docker:old', name: 'serveros-shop-aaaaaaaaaaaa', snapshot: '1760000000-predeploy', bytes: 2048 }] : [],
        now().subHour(),
    );
    await BackupRunner.recordPreDeploy(second);

    return [workspace, machine, workspace.url()];
}

async function rollbackDeploy(machine: Machine, commit: string, snapshots: Bag[], at: Carbon): Promise<DaemonJob> {
    const workspace = await machine.related<Workspace>('workspace');
    const job = await DaemonJob.query().create({
        id: crypto.randomUUID(),
        machine_id: machine.id,
        user_id: workspace.owner_id,
        kind: 'deploy',
        service: 'shop',
        state: 'succeeded',
        command: { job: { type: 'deploy', service: 'shop', repo: 'https://github.com/acme/shop', commit, domains: ['shop.example.com'] } },
        result: { commit, pre_deploy_snapshots: snapshots },
    });
    await job.forceFill({ created_at: at }).save();
    await job.load('machine');

    return job;
}

test('deploys snapshot data first unless the app has it turned off', async () => {
    const [workspace, machine, base] = await rollbackSetup();
    const owner = await ownerOf(workspace);
    const queue = DaemonJobQueue.make();

    await queue.deploy(machine, owner, { type: 'deploy', service: 'shop', commit: 'c' });
    expect(rollbackCommands()[0].snapshot_before).toBe(true);

    (await actingAs(owner).putJson(`${base}/machines/${machine.id}/apps/shop/settings`, { snapshot_before: false })).assertOk().assertJson({ snapshotBefore: false });
    await queue.deploy((await machine.fresh())!, owner, { type: 'deploy', service: 'shop', commit: 'd' });
    expect(rollbackCommands()[1].snapshot_before).toBe(false);

    (await actingAs(owner).putJson(`${base}/machines/${machine.id}/apps/shop/settings`, { snapshot_before: false })).assertOk();
    const settings = await Activity.query().where('action', 'app.settings').sole();
    expect(settings.meta).toEqual({ snapshot_before: false });
    expect(ActivityLine.describe(settings, false).verb).toBe('turned off the snapshot before each deploy of');

    (await actingAs(owner).putJson(`${base}/machines/${machine.id}/apps/nope/settings`, { snapshot_before: false })).assertNotFound();
});

test('a deploy’s snapshots show in the backups history once', async () => {
    const [, machine] = await rollbackSetup();
    const latest = (await DaemonJob.query().where('kind', 'deploy').latest('created_at').first())!;
    await latest.load('machine');
    await BackupRunner.recordPreDeploy(latest);

    const row = await Backup.query().sole();
    expect(row.trigger).toBe('pre-deploy');
    expect(row.service).toBe('docker:old');
    expect(row.snapshot).toBe('1760000000-predeploy');
    expect(row.service_name).toBe('serveros-shop-aaaaaaaaaaaa');
    expect(row.bytes).toBe(2048);
    expect(row.state).toBe('succeeded');
    void machine;
});

test('the versions list says which is live and which can take their data back', async () => {
    const [, machine] = await rollbackSetup();

    const versions = await AppVersions.for(machine, 'shop');
    expect(versions.map((v) => v.commit)).toEqual([ROLLBACK_NEW, ROLLBACK_OLD]);
    expect(versions.map((v) => v.live)).toEqual([true, false]);
    expect(versions[1].restore).toEqual([{ service: 'docker:old', snapshot: '1760000000-predeploy' }]);
    expect(versions[0].restore).toEqual([]);
});

test('rolling back needs the name typed, and sends the snapshot when data goes too', async () => {
    const [workspace, machine, base] = await rollbackSetup();
    const owner = await ownerOf(workspace);
    const url = `${base}/machines/${machine.id}/apps/shop/rollback`;

    (await actingAs(owner).postJson(url, { commit: ROLLBACK_OLD, confirm: 'nope' })).assertUnprocessable();
    (await actingAs(owner).postJson(url, { commit: ROLLBACK_NEW, confirm: 'shop' })).assertStatus(409).assertJsonPath('error', 'That version is already live.');

    (await actingAs(owner).postJson(url, { commit: ROLLBACK_OLD, confirm: 'shop' })).assertAccepted();
    (await actingAs(owner).postJson(url, { commit: ROLLBACK_OLD, confirm: 'shop', with_data: true })).assertAccepted();

    const [code, withData] = rollbackCommands();
    expect(code).toEqual({ type: 'rollback', service: 'shop', release: ROLLBACK_OLD, restore: [] });
    expect(withData.restore).toEqual([{ service: 'docker:old', snapshot: '1760000000-predeploy' }]);
    expect(await Activity.query().where('action', 'service.rollback').count()).toBe(2);
});

test('without a snapshot, only the code can go back', async () => {
    const [workspace, machine, base] = await rollbackSetup(false);

    (await actingAs(await ownerOf(workspace)).postJson(`${base}/machines/${machine.id}/apps/shop/rollback`, { commit: ROLLBACK_OLD, confirm: 'shop', with_data: true }))
        .assertStatus(409)
        .assertJsonPath('error', (e: string) => e.includes('no snapshot of its data'));
});

test('a finished rollback makes the old version live, and its restore can be undone', async () => {
    const [workspace, machine] = await rollbackSetup();
    const job = await AppVersions.make().rollback(machine, await ownerOf(workspace), 'shop', ROLLBACK_OLD, true);
    await job
        .forceFill({ state: 'succeeded', result: { commit: ROLLBACK_OLD, restored: [{ service: 'docker:old', restored: '1760000000-predeploy', pre_restore_snapshot: '1760009999-prerestore' }] } })
        .save();
    await job.load('machine');
    await BackupRunner.recordRollback(job);
    await BackupRunner.recordRollback(job);

    expect((await AppReleases.live((await machine.fresh())!)).shop).toBe('aaaaaaaaaaaa');
    const row = await Backup.query().where('trigger', 'pre-restore').sole();
    expect(row.snapshot).toBe('1760009999-prerestore');
    expect(row.service_name).toBe('serveros-shop-aaaaaaaaaaaa');
});

test('a rollback that puts data back is sent the number of backups to keep, once the daemon takes one', async () => {
    config({ 'daemon.backup_keep_since': '0.1.1-pre.60' });
    const [workspace, machine] = await rollbackSetup();
    await machine.forceFill({ daemon_version: '0.1.1-pre.60', backup_keep: 14 }).save();
    const versions = AppVersions.make();
    const owner = await ownerOf(workspace);

    await versions.rollback(machine, owner, 'shop', ROLLBACK_OLD, true);
    await versions.rollback(machine, owner, 'shop', ROLLBACK_OLD, false);
    await machine.forceFill({ daemon_version: '0.1.1-pre.55' }).save();
    await versions.rollback(machine, owner, 'shop', ROLLBACK_OLD, true);

    const [withData, code, older] = rollbackCommands();
    matchArray(withData, { restore: [{ service: 'docker:old', snapshot: '1760000000-predeploy' }], keep: 14 });
    expect(code).not.toHaveProperty('keep');
    expect(older).not.toHaveProperty('keep');
});

test('a rollback queued before keeping more never offers the backups its restore pruned', async () => {
    config({ 'daemon.backup_keep_since': '0.1.1-pre.60' });
    const [workspace, machine] = await rollbackSetup();
    await machine.forceFill({ daemon_version: '0.1.1-pre.60', backup_keep: 2 }).save();
    const backup = async (snapshot: string): Promise<number> => {
        const row = await machine.backups().create({ service: 'docker:old', service_name: 'serveros-shop-aaaaaaaaaaaa', trigger: 'manual', state: 'succeeded' });
        await row.forceFill({ snapshot, finished_at: now() }).save();

        return row.id;
    };
    const a = await backup('a');
    const b = await backup('b');

    const job = await AppVersions.make().rollback(machine, await ownerOf(workspace), 'shop', ROLLBACK_OLD, true);
    expect(((job.command as Bag).job as Bag).keep).toBe(2);
    await BackupRunner.keep(machine, 14);
    await machine.save();
    const c = await backup('c');
    const d = await backup('d');
    expect(await BackupRunner.keptOnMachine((await machine.fresh())!, 'docker:old')).toEqual([d, c, b, a]);

    // Its restore still keeps 2, so A and B go, even though the rollback
    // failed after it.
    await job.forceFill({ state: 'failed' }).save();
    await BackupRunner.recordRollback(await job.load('machine'));

    expect(await BackupRunner.keptOnMachine((await machine.fresh())!, 'docker:old')).toEqual([d, c]);
});

test('pre-deploy snapshots are kept apart from backups when working out what can be restored', async () => {
    const [, machine] = await rollbackSetup();
    const backup = await machine.backups().create({ service: 'docker:old', service_name: 'serveros-shop-aaaaaaaaaaaa', trigger: 'manual', state: 'succeeded' });
    await backup.forceFill({ snapshot: 'manual-1' }).save();
    for (let i = 1; i <= 4; i++) {
        const row = await machine.backups().create({ service: 'docker:old', service_name: 'serveros-shop-aaaaaaaaaaaa', trigger: 'pre-deploy', state: 'succeeded' });
        await row.forceFill({ snapshot: `pd-${i}` }).save();
    }

    expect(await BackupRunner.keptOnMachine(machine, 'docker:old')).toEqual([backup.id]);
    expect(await BackupRunner.keptOnMachine(machine, 'docker:old', true)).toHaveLength(3);
    expect(await BackupRunner.keptOnMachine(machine, 'docker:old', true)).not.toContain(await Backup.query().where('snapshot', '1760000000-predeploy').value('id'));
});

test('AI apps roll back with the name typed back', async () => {
    const [workspace] = await rollbackSetup();
    const key = await mcpKey(workspace);

    const app = await mcpCall(workspace, key, 'get_app', { machine: 'web-1', app: 'shop' });
    const data = app.data as Bag & { rollback: Bag[] };
    expect(data.snapshotBeforeDeploy).toBe(true);
    expect(data.rollback[1]).toMatchObject({ commit: ROLLBACK_OLD, live: false, withData: true });

    expect((await mcpCall(workspace, key, 'rollback_app', { machine: 'web-1', app: 'shop', commit: 'aaaaaaa' })).text).toContain('confirm set to “shop”');
    expect(rollbackCommands()).toEqual([]);

    const result = await mcpCall(workspace, key, 'rollback_app', { machine: 'web-1', app: 'shop', commit: 'aaaaaaa', with_data: true, confirm: 'shop' });
    expect(result.error).toBe(false);
    expect(rollbackCommands()[0].restore).toHaveLength(1);
    expect(((await Activity.query().where('action', 'service.rollback').sole()).meta as Bag).via).toBe('mcp');
});

async function withDatabase(machine: Machine): Promise<void> {
    const inventory = structuredClone(machine.inventory as Bag & { services: Bag[] });
    inventory.services.push({ key: 'docker:pg', name: 'serveros-shopdb-postgres-1', kind: 'database', ports: [5433], details: { managed: 'true', backup: 'pg_dumpall' } });
    inventory.services.push({ key: 'docker:cache', name: 'serveros-cache-redis-1', kind: 'cache', ports: [6379], details: { managed: 'true', backup: 'tar' } });
    await machine.forceFill({ inventory }).save();
}

test('an app’s database is found from its settings', async () => {
    const [, machine] = await rollbackSetup();
    await withDatabase(machine);
    const detect = (env: Bag): unknown => AppDatabase.detect(machine, env)?.key ?? null;

    expect(detect({ DATABASE_URL: 'postgres://shop:secret@127.0.0.1:5433/shop' })).toBe('docker:pg');
    expect(detect({ DB_CONNECTION: 'pgsql', DB_HOST: 'serveros-shopdb-postgres-1' })).toBe('docker:pg');
    expect(detect({ PGHOST: 'host.docker.internal', PGPORT: '5433' })).toBe('docker:pg');
    expect(detect({ DATABASE_URL: 'postgres://db.example.com:5432/shop' })).toBeNull();
    expect(detect({ REDIS_URL: 'redis://127.0.0.1:6379' })).toBeNull();
});

test('deploys snapshot the app’s database too, unless it’s set to none', async () => {
    const [workspace, machine, base] = await rollbackSetup();
    const owner = await ownerOf(workspace);
    await withDatabase(machine);
    const queue = DaemonJobQueue.make();
    const job = { type: 'deploy', service: 'shop', commit: 'c', env: { DATABASE_URL: 'postgres://u:p@127.0.0.1:5433/shop' } };

    await queue.deploy(machine, owner, job);
    expect(rollbackCommands()[0].snapshot_also).toEqual(['docker:pg']);

    const settings = `${base}/machines/${machine.id}/apps/shop/settings`;
    (await actingAs(owner).putJson(settings, { database: 'none' })).assertOk().assertJson({ database: 'none' });
    await queue.deploy((await machine.fresh())!, owner, job);
    expect(rollbackCommands()[1].snapshot_also).toEqual([]);

    (await actingAs(owner).putJson(settings, { database: 'container:serveros-shopdb-postgres-1' })).assertOk();
    await queue.deploy((await machine.fresh())!, owner, { type: 'deploy', service: 'shop', commit: 'e' });
    expect(rollbackCommands()[2].snapshot_also).toEqual(['docker:pg']);

    (await actingAs(owner).putJson(settings, { database: 'container:nope' })).assertUnprocessable();
    (await actingAs(owner).putJson(settings, { snapshot_before: false })).assertOk();
    await queue.deploy((await machine.fresh())!, owner, job);
    expect(rollbackCommands()[3]).toMatchObject({ snapshot_before: false, snapshot_also: [] });
});

test('rolling back with data puts the database back too', async () => {
    const [workspace, machine] = await rollbackSetup(false);
    await withDatabase(machine);
    const third = await rollbackDeploy(
        machine,
        'cccccccccccc3333333333333333333333333333',
        [
            { service: 'docker:new', name: 'serveros-shop-bbbbbbbbbbbb', snapshot: 'app-snap', bytes: 10 },
            { service: 'docker:pg', name: 'serveros-shopdb-postgres-1', snapshot: 'db-snap', bytes: 99 },
        ],
        now(),
    );
    await third.forceFill({ command: { job: { ...((third.command as Bag).job as Bag), snapshot_also: ['docker:pg'] } } }).save();
    const fresh = (await third.fresh())!;
    await fresh.load('machine');
    await BackupRunner.recordPreDeploy(fresh);

    await AppVersions.make().rollback(machine, await ownerOf(workspace), 'shop', ROLLBACK_NEW, true);

    expect(rollbackCommands()[0].restore).toEqual([
        { service: 'docker:new', snapshot: 'app-snap' },
        { service: 'docker:pg', snapshot: 'db-snap' },
    ]);
});

test('a deploy of an uploaded zip names the file, not our git address', async () => {
    const [workspace, machine] = await rollbackSetup();
    const source = new DeploySource();
    await source.forceFill({ token: Str.random(48), workspace_id: workspace.id, filename: 'shop.zip', size: 10, received: 10, status: 'ready', expires_at: now().addHour() }).save();

    await DaemonJobQueue.make().deploy(machine, (await ownerOf(workspace)) as User, { type: 'deploy', service: 'shop', repo: source.repoUrl(), commit: 'c' });

    const entry = await Activity.query().where('action', 'service.deploy').sole();
    expect((entry.meta as Bag).upload).toBe('shop.zip');
    expect(ActivityLine.describe(entry, false).after).toBe('from shop.zip');
});

test('a Compose app rolls back by deploying the earlier version again', async () => {
    const [workspace, machine] = await rollbackSetup();
    const owner = await ownerOf(workspace);
    for (const job of await DaemonJob.query().where('kind', 'deploy').get()) {
        const spec = (job.command as Bag).job as Bag;
        await job.forceFill({ command: { job: { ...spec, compose_file: 'compose.yaml', env: { A: spec.commit } } } }).save();
    }

    const versions = await AppVersions.for(machine, 'shop');
    expect(versions.flatMap((v) => v.restore)).toEqual([]);

    await expect(AppVersions.make().rollback(machine, owner, 'shop', ROLLBACK_OLD, true)).rejects.toThrow('rolls back its code only');

    const job = await AppVersions.make().rollback(machine, owner, 'shop', ROLLBACK_OLD, false);
    expect(job.kind).toBe('deploy');
    const sent = rollbackCommands()[rollbackCommands().length - 1];
    expect(sent.type).toBe('deploy');
    expect(sent.commit).toBe(ROLLBACK_OLD);
    expect(sent.compose_file).toBe('compose.yaml');
    expect(sent.env).toEqual({ A: ROLLBACK_OLD });
});

test('an app redeployed beside itself is still recognised by its container', async () => {
    expect(AppReleases.parse('serveros-shop-aaaaaaaaaaaa-b')).toEqual({ app: 'shop', commit: 'aaaaaaaaaaaa', copy: 1 });
    expect(AppReleases.parse('/serveros-my-shop-aaaaaaaaaaaa')).toEqual({ app: 'my-shop', commit: 'aaaaaaaaaaaa', copy: 1 });
    expect(AppReleases.parse('serveros-shop-aaaaaaaaaaaa-c')).toBeNull();

    const [, machine] = await rollbackSetup();
    expect((await AppVersionController.lastDeploy(machine, 'serveros-shop-bbbbbbbbbbbb-b'))?.service).toBe('shop');
    expect(Placement.containers(machine, 'shop')).not.toHaveLength(0);
});
