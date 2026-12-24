/** tests/Feature/MachineMoveTest.php */
import fs from 'node:fs';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { artisan } from '@/server/console/kernel';
import { db, transaction } from '@/server/db';
import { Plan } from '@/server/enums/Plan';
import { Http, type ClientRequest } from '@/server/httpClient';
import { PointCloudflareDomains } from '@/server/jobs/PointCloudflareDomains';
import { config as getConfig } from '@/server/laravel/config';
import type { Carbon } from '@/server/laravel/carbon';
import { now } from '@/server/laravel/clock';
import { app } from '@/server/laravel/container';
import { basePath, langPath } from '@/server/laravel/paths';
import { Str } from '@/server/laravel/str';
import { Activity } from '@/server/models/Activity';
import { AppDeployHook } from '@/server/models/AppDeployHook';
import { AppRemote } from '@/server/models/AppRemote';
import { BackupDestination } from '@/server/models/BackupDestination';
import { DaemonJob } from '@/server/models/DaemonJob';
import { DeploySource } from '@/server/models/DeploySource';
import { Integration } from '@/server/models/Integration';
import { IntegrationDnsRecord } from '@/server/models/IntegrationDnsRecord';
import { Machine } from '@/server/models/Machine';
import { MachineMove } from '@/server/models/MachineMove';
import { MachineMoveApp } from '@/server/models/MachineMoveApp';
import { MachineMoveCopy } from '@/server/models/MachineMoveCopy';
import { Project } from '@/server/models/Project';
import { ProjectNode } from '@/server/models/ProjectNode';
import type { User } from '@/server/models/User';
import { Workspace } from '@/server/models/Workspace';
import { Queue } from '@/server/queue/QueueManager';
import { ActivityLine } from '@/server/support/Activity/ActivityLine';
import { isUniqueViolation } from '@/server/support/Auth/GoogleTeamAccess';
import { BackupReceivers } from '@/server/support/Backups/BackupReceivers';
import { ReceiverKey } from '@/server/support/Backups/ReceiverKey';
import { DaemonGatewayClient, RuntimeException } from '@/server/support/DaemonGatewayClient';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { AppScaling } from '@/server/support/Deploys/AppScaling';
import { Autoscaler } from '@/server/support/Deploys/Autoscaler';
import { CloudflareDns } from '@/server/support/Integrations/Cloudflare/CloudflareDns';
import { MachineMoves } from '@/server/support/Machines/MachineMoves';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, pestTest, travel, withHeaders, type TestResponse } from '@tests/harness';
import { FakeCloudflare } from '@tests/Support/FakeCloudflare';
import { Exceptions } from '@tests/Support/Socialite';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Bag = Record<string, any>;
type Setup = [workspace: Workspace, from: Machine, to: Machine, url: string];
type Ready = [workspace: Workspace, from: Machine, to: Machine, url: string, move: MachineMove];
type Before = (from: Machine, to: Machine) => unknown;

const GB = 1024 ** 3;
const ownerOf = async (workspace: Workspace): Promise<User> => (await workspace.related<User>('owner'))!;
const workspaceOf = async (machine: Machine): Promise<Workspace> => (await machine.related<Workspace>('workspace'))!;
const fresh = async (machine: Machine): Promise<Machine> => (await machine.fresh())!;
const bag = (response: TestResponse): Bag => response.json() as Bag;
const tick = (): Promise<void> => MachineMoves.make().tick(now());
const jobOf = (id: string | null): Promise<DaemonJob> => DaemonJob.query().findOrFail(id!) as Promise<DaemonJob>;
const jobIn = (job: DaemonJob): Bag => (job.command as Bag).job;
const shown = (move: MachineMove): Promise<Bag> => MachineMoves.present(move) as Promise<Bag>;

/** As the workspace's owner. */
async function send(workspace: Workspace, url: string, body: Bag = {}): Promise<TestResponse> {
    return actingAs(await ownerOf(workspace)).postJson(url, body);
}

async function read(workspace: Workspace, url: string): Promise<TestResponse> {
    return actingAs(await ownerOf(workspace)).getJson(url);
}

beforeEach(() => {
    app.instance('sleep', { usleep: () => undefined });
});

/** Listeners a test adds to a model; the next test starts without them. */
let listening = false;
afterEach(() => {
    listening = false;
});

async function moveSetup(): Promise<Setup> {
    config({
        'daemon.commands_enabled': true,
        'daemon.gateway_internal_url': 'http://127.0.0.1:8090',
        'daemon.gateway_secret': 'test-gateway-secret',
        'serveros.moves': true,
    });
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202) });

    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const from = await MachineFactory.new().for(workspace).create({ name: 'old-box' });
    await from
        .forceFill({
            uid: Str.uuid(),
            last_seen_at: now(),
            daemon_version: 'v0.1.1-pre.60',
            facts: { arch: 'x86_64', docker_version: '27.0.1', memory_bytes: 8 * GB },
            memory_used_mb: 2048,
            disks: [{ mount: '/', used: 30 * GB, total: 80 * GB }],
            inventory: {
                services: [
                    { key: 'docker:web', name: 'serveros-shop-aaaaaaaaaaaa', kind: 'app', status: 'running', managed: true, origin: 'created', details: { managed: 'true', backup: 'tar' } },
                    {
                        key: 'docker:pg', name: 'serveros-shopdb-postgres-1', kind: 'database', status: 'running', managed: true, origin: 'created',
                        details: { managed: 'true', compose_project: 'serveros-shopdb', backup: 'pg_dumpall' },
                    },
                    { key: 'docker:legacy', name: 'legacy-api', kind: 'app', managed: true, origin: 'adopted', details: { managed: 'true' } },
                    { key: 'systemd:nginx.service', name: 'nginx', kind: 'web_server', details: [] },
                ],
                scheduled: [
                    { command: 'curl -H "Authorization: Bearer s3cret-token" https://example.com/ping', schedule: '0 3 * * *', source: '/etc/crontab', user: 'root' },
                    { command: '/usr/bin/serverosd backfill', schedule: '*/5 * * * *', source: '/etc/cron.d/serveros', user: 'root' },
                ],
            },
        })
        .save();

    const to = await MachineFactory.new().for(workspace).create({ name: 'new-box' });
    await to
        .forceFill({
            uid: Str.uuid(),
            last_seen_at: now(),
            ip_address: '203.0.113.20',
            daemon_version: 'v0.1.1-pre.60',
            facts: { arch: 'x86_64', docker_version: '27.0.1', memory_bytes: 16 * GB },
            memory_used_mb: 1024,
            disks: [{ mount: '/', used: 5 * GB, total: 160 * GB }],
            inventory: { services: [], listeners: [{ port: 22, address: '0.0.0.0', proto: 'tcp' }], firewall: { backend: 'ufw', active: true } },
        })
        .save();

    await moveDeploy(from, 'shop', {
        repo: 'https://github.com/acme/shop', commit: 'a'.repeat(40), dockerfile: 'Dockerfile',
        env: { DB_PASSWORD: 'hunter2-secret', APP_URL: 'https://shop.example.com' },
        files: { '.env.production': 'API_KEY=file-secret' },
        domains: ['shop.example.com'], port: 3000,
        health: { path: '/up', expected_status: 200, timeout_secs: 30, retries: 5 },
    });
    await moveDeploy(from, 'shopdb', { repo: '', commit: 'stack', compose_file: 'compose.yaml', env: { POSTGRES_PASSWORD: 'pg-secret' }, port: 5433 });

    return [workspace, from, to, workspace.url(`machines/${from.id}`)];
}

async function moveDeploy(machine: Machine, name: string, spec: Bag): Promise<DaemonJob> {
    return DaemonJob.query().create({
        id: Str.uuid(),
        machine_id: machine.id,
        user_id: (await workspaceOf(machine)).owner_id,
        kind: 'deploy',
        service: name,
        state: 'succeeded',
        command: { job: { type: 'deploy', service: name, ...spec } },
    });
}

/** The machine is found to run something more: a release of an app, unless it's said otherwise. */
async function moveFound(machine: Machine, name: string, service: Bag = {}): Promise<void> {
    const inventory = structuredClone(machine.inventory) as Bag;
    inventory.services.push({ key: `docker:${name}`, name: `serveros-${name}-bbbbbbbbbbbb`, kind: 'app', managed: true, origin: 'created', details: { managed: 'true' }, ...service });
    await machine.forceFill({ inventory }).save();
}

async function moveListeners(machine: Machine, listeners: Bag[]): Promise<void> {
    await machine.forceFill({ inventory: { ...(machine.inventory as Bag), listeners } }).save();
}

async function moveCheck(workspace: Workspace, url: string, to: Machine): Promise<{ ready: boolean; apps: Bag[]; blocking: string[]; warnings: string[] }> {
    return (await send(workspace, `${url}/move-check`, { to: to.id })).assertOk().json() as never;
}

const named = (apps: Bag[], key?: string): Bag => Object.fromEntries(apps.map((a) => [a.name, key ? a[key] : a]));

test('the machine file describes what ServerOS deployed without any secret values', async () => {
    const [workspace, from, , url] = await moveSetup();

    const response = (await actingAs(await ownerOf(workspace)).get(`${url}/machine-file`)).assertOk().assertHeader('Content-Disposition', 'attachment; filename="old-box.serveros.json"');

    const file = bag(response);
    expect(file).toMatchObject({ kind: 'serveros-machine', version: 1 });
    expect(file.machine).toMatchObject({ name: 'old-box', arch: 'x86_64', daemon_version: 'v0.1.1-pre.60' });
    expect(file.apps.map((a: Bag) => a.name)).toEqual(['shop', 'shopdb']);
    expect(file.apps[0]).toMatchObject({
        source: 'git', repo: 'https://github.com/acme/shop', env: ['APP_URL', 'DB_PASSWORD'],
        files: ['.env.production'], domains: ['shop.example.com'], data: ['tar'],
        health: { path: '/up', expected_status: 200, timeout_secs: 30, retries: 5 },
    });
    expect(file.apps[0]).not.toHaveProperty('services');
    expect(file.apps[1]).toMatchObject({ source: 'stack', repo: null, commit: null, port: 5433, data: ['pg_dumpall'] });
    expect(file.not_moved.map((s: Bag) => s.key)).toEqual(['docker:legacy', 'systemd:nginx.service']);
    expect(file.not_moved[0].reason).toContain('adopted');
    expect(file.scheduled).toEqual([{ kind: 'cron', schedule: '0 3 * * *', user: 'root', service: null }]);

    const raw = response.getContent();
    for (const secret of ['hunter2-secret', 'file-secret', 'pg-secret', 's3cret-token']) expect(raw).not.toContain(secret);

    const activity = (await Activity.query().where('action', 'machine.file').sole()) as Activity;
    expect(activity.machine_id).toBe(from.id);
    expect((await ActivityLine.describe(activity, false)).verb).toBe('downloaded the machine file of');
});

test('an uploaded app is described without the upload’s secret address', async () => {
    const [workspace, from, , url] = await moveSetup();
    await (await moveDeploy(from, 'shop', { repo: `https://panel.test/api/deploy-sources/${'t'.repeat(48)}.git`, commit: 'b'.repeat(40) })).forceFill({ created_at: now().addMinute() }).save();

    const response = (await read(workspace, `${url}/machine-file`)).assertOk();

    expect(bag(response).apps[0]).toMatchObject({ source: 'upload', repo: null });
    expect(response.getContent()).not.toContain('t'.repeat(48));
});

test('only people who manage machines can download the file or check a move', async () => {
    const [workspace, , to, url] = await moveSetup();
    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: 'viewer' });

    (await actingAs(viewer).get(`${url}/machine-file`)).assertForbidden();
    (await actingAs(viewer).postJson(`${url}/move-check`, { to: to.id })).assertForbidden();
    expect(await Activity.query().where('action', 'machine.file').exists()).toBe(false);
});

test('a move is checked against a machine in the same workspace only', async () => {
    const [workspace, from, , url] = await moveSetup();
    const elsewhere = await MachineFactory.new().create();

    (await send(workspace, `${url}/move-check`, { to: from.id })).assertJsonValidationErrors('to');
    (await send(workspace, `${url}/move-check`, { to: elsewhere.id })).assertJsonValidationErrors('to');
});

test('a move onto a ready machine has no blockers, and says what won’t move', async () => {
    const [workspace, , to, url] = await moveSetup();

    const check = await moveCheck(workspace, url, to);

    expect(check.ready).toBe(true);
    expect(check.blocking).toEqual([]);
    expect(check.apps.map((a) => a.name)).toEqual(['shop', 'shopdb']);
    const warnings = check.warnings.join('\n');
    expect(warnings).toContain('shop keeps files outside its container');
    expect(warnings).toContain('Point shop.example.com at new-box only when you switch over');
    expect(warnings).toContain('2 services on old-box weren’t deployed by ServerOS');
    expect(warnings).toContain('1 scheduled task on old-box won’t move');

    expect(await DaemonJob.query().where('kind', '!=', 'deploy').exists()).toBe(false);
    Http.assertNothingSent();
});

test('scheduled tasks a stock Ubuntu install and its packages set up don’t count as ones that won’t move', async () => {
    const [workspace, from, to, url] = await moveSetup();
    const cron = (source: string, schedule: string, command: string, user = 'root'): Bag => ({ source, schedule, command, user });
    const periodic = (period: string, script: string): Bag => cron(`/etc/cron.${period}`, `@${period}`, `/etc/cron.${period}/${script}`);
    const timer = (unit: string, schedule: string): Bag => ({ source: 'systemd-timer', schedule, command: unit.replace('.timer', '.service'), unit, description: null });
    // What the daemon reports for a fresh Ubuntu 24.04 server with sysstat and PHP, plus one job of the person's own.
    const scheduled = [
        cron('/etc/crontab', '17 * * * *', 'cd / && run-parts --report /etc/cron.hourly'),
        cron('/etc/crontab', '25 6 * * *', 'test -x /usr/sbin/anacron || { cd / && run-parts --report /etc/cron.daily; }'),
        cron('/etc/crontab', '47 6 * * 7', 'test -x /usr/sbin/anacron || { cd / && run-parts --report /etc/cron.weekly; }'),
        cron('/etc/crontab', '52 6 1 * *', 'test -x /usr/sbin/anacron || { cd / && run-parts --report /etc/cron.monthly; }'),
        ...['apport', 'apt-compat', 'dpkg', 'logrotate', 'man-db', 'sysstat'].map((script) => periodic('daily', script)),
        periodic('weekly', 'man-db'),
        cron('/etc/cron.d/sysstat', '5-55/10 * * * *', 'command -v debian-sa1 > /dev/null && debian-sa1 1 1'),
        cron('/etc/cron.d/sysstat', '59 23 * * *', 'command -v debian-sa1 > /dev/null && debian-sa1 60 2'),
        cron('/etc/cron.d/php', '09,39 * * * *', '[ -x /usr/lib/php/sessionclean ] && if [ ! -d /run/systemd/system ]; then /usr/lib/php/sessionclean; fi'),
        timer('apt-daily.timer', '*-*-* 6,18:00'),
        timer('apt-daily-upgrade.timer', '*-*-* 6:00'),
        timer('dpkg-db-backup.timer', 'daily'),
        timer('e2scrub_all.timer', 'Sun *-*-* 03:10:00'),
        timer('fstrim.timer', 'weekly'),
        timer('fwupd-refresh.timer', '*-*-* 6,18:00'),
        timer('logrotate.timer', 'daily'),
        timer('man-db.timer', 'daily'),
        timer('motd-news.timer', '*-*-* 6,18:00:00'),
        timer('snapd.snap-repair.timer', '*-*-* 05:28'),
        timer('sysstat-collect.timer', '*:00/10'),
        timer('sysstat-summary.timer', '*-*-* 00:07:00'),
        timer('ua-timer.timer', 'OnUnitActiveSec=6h'),
        timer('update-notifier-download.timer', 'OnUnitActiveSec=1d'),
        timer('update-notifier-motd.timer', 'OnUnitActiveSec=7d'),
        cron('/etc/cron.d/serveros', '*/5 * * * *', '/usr/bin/serverosd backfill'),
        cron('crontab:deploy', '* * * * *', 'cd /srv/shop && php artisan schedule:run >> /dev/null 2>&1', 'deploy'),
    ];
    await from.forceFill({ inventory: { ...(from.inventory as Bag), scheduled } }).save();

    expect(bag((await read(workspace, `${url}/machine-file`)).assertOk()).scheduled).toEqual([{ kind: 'cron', schedule: '* * * * *', user: 'deploy', service: null }]);
    expect((await moveCheck(workspace, url, to)).warnings.join('\n')).toContain('1 scheduled task on old-box won’t move.');

    // Only what's known to come with the OS is left out: a script or timer of the person's own,
    // or a run-parts line that runs something more, still counts.
    await from
        .forceFill({
            inventory: {
                ...(from.inventory as Bag),
                scheduled: [
                    ...scheduled,
                    periodic('daily', 'backup-db'),
                    timer('backup.timer', 'daily'),
                    cron('/etc/crontab', '30 2 * * *', 'run-parts /etc/cron.daily && /usr/local/bin/sync-offsite'),
                ],
            },
        })
        .save();
    expect((await moveCheck(workspace, url, to)).warnings.join('\n')).toContain('4 scheduled tasks on old-box won’t move.');
});

test('name and port clashes, a missing Docker and an offline machine block a move', async () => {
    const [workspace, , to, url] = await moveSetup();
    await to
        .forceFill({
            last_seen_at: now().subMinutes(10),
            facts: { arch: 'aarch64' },
            inventory: {
                services: [{ key: 'systemd:shop.service', name: 'serveros-shop-cccccccccccc', kind: 'app', details: [] }],
                listeners: [{ port: 5433, address: '127.0.0.1', proto: 'tcp' }],
            },
        })
        .save();

    const check = await moveCheck(workspace, url, to);

    expect(check.ready).toBe(false);
    const blocking = check.blocking.join('\n');
    expect(blocking).toContain('new-box is offline');
    expect(blocking).toContain('Docker isn’t installed on new-box');
    expect(blocking).toContain('Something called shop is already on new-box');
    expect(blocking).toContain('Port 5433, which shopdb uses, is already taken on new-box');
    expect(check.warnings.join('\n')).toContain('old-box is x86_64 and new-box is aarch64');
});

test('a move warns about a smaller or older destination and blocks cleared uploads', async () => {
    const [workspace, from, to, url] = await moveSetup();
    await (await moveDeploy(from, 'shop', { repo: `https://panel.test/api/deploy-sources/${'c'.repeat(48)}.git`, commit: 'b'.repeat(40) })).forceFill({ created_at: now().addMinute() }).save();
    await to
        .forceFill({
            daemon_version: 'v0.1.1-pre.40',
            facts: { arch: 'x86_64', docker_version: '27.0.1', memory_bytes: GB },
            disks: [{ mount: '/', used: 15 * GB, total: 20 * GB }],
        })
        .save();

    const check = await moveCheck(workspace, url, to);

    const [blocking, warnings] = [check.blocking.join('\n'), check.warnings.join('\n')];
    expect(blocking).toContain('The code uploaded for shop has been cleared');
    expect(warnings).toContain('new-box runs an older daemon (v0.1.1-pre.40)');
    expect(warnings).toContain('new-box has less free memory than old-box uses now');
    expect(warnings).toContain('new-box has less free disk than old-box uses now');
    expect(blocking).toContain('new-box’s daemon is too old to receive apps’ data');
});

/** An upload of the shop's code, deployed last on the machine. */
async function moveUpload(workspace: Workspace, from: Machine, expires: Carbon): Promise<DeploySource> {
    const source = new DeploySource({ token: Str.random(48), filename: 'shop.zip', commit: 'b'.repeat(40), size: 10, received: 10, status: 'ready', expires_at: expires });
    await source.forceFill({ workspace_id: workspace.id }).save();
    await (await moveDeploy(from, 'shop', { repo: source.repoUrl(), commit: 'b'.repeat(40), dockerfile: 'Dockerfile' })).forceFill({ created_at: now().addMinute() }).save();

    return source;
}

test('an upload past its expiry that hasn’t been pruned is still there to move', async () => {
    const [workspace, from, to, url] = await moveSetup();
    const source = await moveUpload(workspace, from, now().subMinutes(20));
    const cleared = 'The code uploaded for shop has been cleared. Deploy it again on old-box first.';

    expect(source.usable()).toBe(false);
    expect((await moveCheck(workspace, url, to)).blocking).not.toContain(cleared);

    // Prune keeps the upload an app was last deployed from.
    await artisan('deploy-sources:prune').assertSuccessful();
    expect(((await source.fresh()) as DeploySource | null)?.usable()).toBe(true);
    expect((await moveCheck(workspace, url, to)).blocking).not.toContain(cleared);

    // An upload that has stopped, or that's gone, has been cleared.
    await source.forceFill({ status: 'failed' }).save();
    expect((await moveCheck(workspace, url, to)).blocking).toContain(cleared);
    await source.delete();
    expect((await moveCheck(workspace, url, to)).blocking).toContain(cleared);
});

test('a move keeps the upload it deploys from, so the destination can fetch it', async () => {
    fakeMoveKeys();
    const [workspace, from, to, url] = await moveSetup();
    const source = await moveUpload(workspace, from, now().subMinutes(20));

    (await send(workspace, `${url}/moves`, { to: to.id })).assertAccepted();

    const deploy = (await moveJobs(to, 'deploy')).find((j) => j.service === 'shop')!;
    expect(jobIn(deploy).repo).toBe(source.repoUrl());
    expect(((await source.fresh()) as DeploySource | null)?.usable()).toBe(true);
});

test('the settings page offers the workspace’s other machines to move to', async () => {
    const [workspace, , to, url] = await moveSetup();
    await MachineFactory.new().create({ name: 'not-ours' });

    (await actingAs(await ownerOf(workspace)).get(`${url}/settings`)).assertInertia((page) => page.where('moveTargets', [{ id: to.id, name: 'new-box' }]));
});

test('people who can’t manage machines aren’t sent the machines to move to', async () => {
    const [workspace, , , url] = await moveSetup();
    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: 'viewer' });

    (await actingAs(viewer).get(`${url}/settings`)).assertInertia((page) => page.where('canManage', false).where('moveTargets', []));
});

test('an image app is described by its image, and takes no port of the machine', async () => {
    const [workspace, from, to, url] = await moveSetup();
    const digest = `sha256:${'b'.repeat(64)}`;
    await moveFound(from, 'hub');
    await moveDeploy(from, 'hub', {
        repo: '', commit: 'b'.repeat(40), dockerfile: 'Dockerfile', port: 80,
        files: { Dockerfile: `FROM docker.io/library/nginx:1.27@${digest}\n` }, env: { TOKEN: 'image-secret' },
    });
    await moveFound(from, 'ghcr');
    await moveDeploy(from, 'ghcr', {
        repo: '', commit: 'b'.repeat(40), port: 80, files: [],
        build: { method: 'image', image: 'ghcr.io/acme/app:1.4', args: { KEY: 'arg-secret' } },
        registries: [{ host: 'ghcr.io', username: 'acme', password: 'registry-secret' }],
    });
    await moveListeners(to, [{ port: 80, address: '0.0.0.0', proto: 'tcp', exe: '/usr/bin/caddy' }]);

    const response = (await read(workspace, `${url}/machine-file`)).assertOk();
    const apps = named(bag(response).apps);
    expect(apps.hub).toMatchObject({ source: 'image', image: 'nginx:1.27', digest, repo: null, commit: null, build: null, dockerfile: null, files: [] });
    expect(apps.ghcr).toMatchObject({ source: 'image', image: 'ghcr.io/acme/app:1.4', digest: null });
    expect(apps.shopdb).toMatchObject({ source: 'stack', image: null, digest: null, build: null });
    for (const secret of ['image-secret', 'arg-secret', 'registry-secret', 'FROM ']) expect(response.getContent()).not.toContain(secret);

    const check = await moveCheck(workspace, url, to);
    expect(check.ready).toBe(true);
    expect(check.blocking).toEqual([]);
    expect(named(check.apps, 'source')).toMatchObject({ hub: 'image', ghcr: 'image' });
});

test('a code app is described with how it’s built, without what its build reads', async () => {
    const [workspace, from, , url] = await moveSetup();
    await moveFound(from, 'api');
    await moveDeploy(from, 'api', {
        repo: 'https://github.com/acme/api', commit: 'b'.repeat(40),
        build: { method: 'railpack', install_command: 'npm ci', build_command: 'npm run build', start_command: 'node server.js', args: { NPM_TOKEN: 'arg-secret' } },
    });
    await moveFound(from, 'site');
    await moveDeploy(from, 'site', {
        repo: 'https://github.com/acme/site', commit: 'b'.repeat(40), dockerfile: 'docker/web.Dockerfile',
        build: { method: 'dockerfile', target: 'production' },
    });

    const response = (await read(workspace, `${url}/machine-file`)).assertOk();
    const apps = named(bag(response).apps);

    expect(apps.api.build).toEqual({ method: 'railpack', install_command: 'npm ci', build_command: 'npm run build', start_command: 'node server.js' });
    expect(apps.site.build).toEqual({ method: 'dockerfile', target: 'production' });
    expect(apps.site.dockerfile).toBe('docker/web.Dockerfile');
    expect(response.getContent()).not.toContain('arg-secret');
});

test('after a rollback the file has the version that’s live', async () => {
    const [workspace, from, , url] = await moveSetup();
    const [old, newer] = [`sha256:${'c'.repeat(64)}`, `sha256:${'d'.repeat(64)}`];
    await moveFound(from, 'hub');
    for (const [digest, digit, minutes] of [[old, 'c', -2], [newer, 'd', -1]] as const) {
        await (
            await moveDeploy(from, 'hub', { repo: '', commit: digit.repeat(40), dockerfile: 'Dockerfile', files: { Dockerfile: `FROM docker.io/library/nginx:1.27@${digest}\n` }, port: 80 })
        )
            .forceFill({ created_at: now().addMinutes(5 + minutes) })
            .save();
    }
    await (await moveDeploy(from, 'shop', { repo: 'https://github.com/acme/shop', commit: 'e'.repeat(40), dockerfile: 'Dockerfile' })).forceFill({ created_at: now().addMinutes(4) }).save();
    for (const [name, digit] of [['shop', 'a'], ['hub', 'c']]) {
        await (await moveDeploy(from, name, {})).forceFill({ kind: 'rollback', result: { commit: digit.repeat(12) }, created_at: now().addMinutes(10) }).save();
    }

    const apps = named(bag((await read(workspace, `${url}/machine-file`)).assertOk()).apps);

    expect(apps.shop.commit).toBe('a'.repeat(40));
    expect(apps.hub.digest).toBe(old);
});

test('copies of another machine’s app aren’t this machine’s to move', async () => {
    config({ 'daemon.multi_server_since': '0.1.0' });
    const [workspace, from, to, url] = await moveSetup();
    const main = await MachineFactory.new().for(workspace).create({ name: 'main-box' });
    await AppRemote.query().create({ machine_id: main.id, service: 'shop', node_machine_id: from.id, replicas: 1, target: 1, ports: [21001], state: 'serving' });

    const file = bag((await read(workspace, `${url}/machine-file`)).assertOk());
    expect(file.apps.map((a: Bag) => a.name)).toEqual(['shopdb']);
    expect(file.copies).toEqual([{ name: 'shop', of_machine: 'main-box' }]);
    expect(file.not_moved.map((s: Bag) => s.key)).toEqual(['docker:legacy', 'systemd:nginx.service']);

    const check = await moveCheck(workspace, url, to);
    expect(check.apps.map((a) => a.name)).toEqual(['shopdb']);
    expect(check.warnings).toContain('shop on old-box is a copy of the app on main-box, so it won’t move.');
    expect(check.warnings.join('\n')).toContain('2 services on old-box');
    expect(check.warnings.join('\n')).not.toContain('shop.example.com');
});

test('a domain another app on the target serves blocks a move, and names it', async () => {
    const [workspace, , to, url] = await moveSetup();
    await moveDeploy(to, 'blog', { repo: 'https://github.com/acme/blog', commit: 'b'.repeat(40), domains: ['Shop.example.com'] });

    // Only an app that's still there keeps its domain.
    expect((await moveCheck(workspace, url, to)).ready).toBe(true);

    await moveFound(to, 'blog');
    const check = await moveCheck(workspace, url, to);
    expect(check.ready).toBe(false);
    expect(check.blocking).toEqual(['shop.example.com, which shop uses, is already the domain of blog on new-box. Move or remove it there first.']);
});

test('a repository’s Compose file needs its port on the target, and code doesn’t', async () => {
    const [workspace, from, to, url] = await moveSetup();
    await moveListeners(to, [{ port: 8080, address: '0.0.0.0', proto: 'tcp' }]);
    const spec = { repo: 'https://github.com/acme/tools', commit: 'b'.repeat(40), port: 8080 };
    await moveFound(from, 'tools', { name: 'serveros-tools-web-1', details: { managed: 'true', compose_project: 'serveros-tools' } });
    const deploy = await moveDeploy(from, 'tools', { ...spec, dockerfile: 'Dockerfile' });

    expect((await moveCheck(workspace, url, to)).blocking).toEqual([]);

    await deploy.forceFill({ command: { job: { type: 'deploy', service: 'tools', ...spec, compose_file: 'compose.yaml' } } }).save();
    const check = await moveCheck(workspace, url, to);
    expect(named(check.apps, 'source')).toMatchObject({ tools: 'git' });
    expect(check.blocking).toEqual(['Port 8080, which tools uses, is already taken on new-box.']);
});

test('apps with domains need ports 80 and 443 for the target’s proxy', async () => {
    config({ 'daemon.external_proxy_since': '0.1.0' });
    const [workspace, from, to, url] = await moveSetup();
    const listen = (exe: string) => moveListeners(to, [80, 443].map((port) => ({ port, address: '0.0.0.0', proto: 'tcp', exe })));

    await listen('/usr/bin/caddy');
    expect((await moveCheck(workspace, url, to)).blocking).toEqual([]);

    await listen('/usr/sbin/nginx');
    expect((await moveCheck(workspace, url, to)).blocking).toEqual([
        'nginx is using port 80 on new-box, which apps with domains need. ServerOS won’t stop it, so free the port first.',
        'nginx is using port 443 on new-box, which apps with domains need. ServerOS won’t stop it, so free the port first.',
    ]);

    // Its own proxy, or none at all.
    for (const proxy of ['nginx', 'none']) {
        await to.forceFill({ proxy }).save();
        expect((await moveCheck(workspace, url, to)).blocking).toEqual([]);
    }
    config({ 'daemon.external_proxy_since': '9.0.0' });
    expect((await moveCheck(workspace, url, to)).blocking.join('\n')).toContain('The daemon on new-box is too old to deploy without a reverse proxy');

    // Without a domain there's nothing for the proxy to serve.
    await to.forceFill({ proxy: 'caddy' }).save();
    await DaemonJob.query().where('machine_id', from.id).where('service', 'shop').delete();
    expect((await moveCheck(workspace, url, to)).blocking).toEqual([]);
});

test('a move takes off the memory the target already uses', async () => {
    const [workspace, , to, url] = await moveSetup();
    const line = 'new-box has less free memory than old-box uses now.';

    expect((await moveCheck(workspace, url, to)).warnings).not.toContain(line);

    // 16 GB, 15 of them used, for an old machine that uses 2.
    await to.forceFill({ memory_used_mb: 15 * 1024 }).save();
    expect((await moveCheck(workspace, url, to)).warnings).toContain(line);
});

test('a move warns when the target has backups off', async () => {
    const [workspace, , to, url] = await moveSetup();
    const line = 'Backups are off on new-box. Turn them on there so what you move is backed up.';
    expect((await moveCheck(workspace, url, to)).warnings).toContain(line);

    const destination = new BackupDestination();
    await destination.forceFill({ workspace_id: workspace.id, name: 'Bucket', type: 's3', settings: {} }).save();
    await to.forceFill({ backup_schedule: 'daily', backup_destination_id: destination.id }).save();
    expect((await moveCheck(workspace, url, to)).warnings).not.toContain(line);
});

test('what a move check says comes in the person’s language', async () => {
    const source = ['support/Machines/MachineMoveCheck.ts', 'support/Machines/MachineMoves.ts', 'http/controllers/MachineMoveController.ts']
        .map((file) => fs.readFileSync(basePath(`src/server/${file}`), 'utf8'))
        .join('');
    const found = [...source.matchAll(/(?:\bsay|transChoice|__)\(\s*'([^']+)'/gu)].map((match) => match[1]);
    expect(found.length).toBeGreaterThan(20);
    for (const code of ['de', 'es', 'hi', 'zh-CN']) {
        const strings = JSON.parse(fs.readFileSync(langPath(`${code}.json`), 'utf8')) as Bag;
        expect(found.filter((text) => !(text in strings)), `lang/${code}.json doesn’t have every string of the move check`).toEqual([]);
    }

    const [workspace, , to, url] = await moveSetup();
    for (const [code, line] of Object.entries({
        de: 'Auf new-box sind Backups ausgeschaltet. Schalten Sie sie dort ein',
        'zh-CN': 'new-box 上的备份已关闭',
    })) {
        await (await ownerOf(workspace)).forceFill({ locale: code }).save();
        expect((await moveCheck(workspace, url, to)).warnings.join('\n')).toContain(line);
    }
});

test('a missing Docker is installed from the dashboard, or by hand on an older daemon', async () => {
    const [workspace, , to, url] = await moveSetup();
    await to.forceFill({ facts: { arch: 'x86_64', memory_bytes: 16 * GB } }).save();

    expect((await moveCheck(workspace, url, to)).blocking).toEqual([
        'Docker isn’t installed on new-box. Install it from the dashboard first (it takes a few minutes), then check the move again.',
    ]);

    config({ 'daemon.deploy_build_since': '9.0.0' });
    expect((await moveCheck(workspace, url, to)).blocking).toEqual([
        'Docker isn’t installed on new-box. Run `curl -fsSL https://get.docker.com | sh` on it as root, then check the move again.',
    ]);
});

test('why a machine can’t take work comes in the person’s language too', async () => {
    config({ 'serveros.hard_paywall': false });
    const [workspace, , to, url] = await moveSetup();
    await (await ownerOf(workspace)).forceFill({ locale: 'de' }).save();

    await to.forceFill({ last_seen_at: now().subMinutes(10) }).save();
    expect((await moveCheck(workspace, url, to)).blocking).toContain(
        'new-box ist offline und kann gerade keine Aufträge annehmen. Prüfen Sie, ob die Maschine eingeschaltet ist und der ServerOS-Daemon läuft.',
    );

    await to.forceFill({ last_seen_at: now() }).save();
    await workspace.forceFill({ plan: null, billing_interval: null, trial_ends_at: now().subDay() }).save();
    expect((await moveCheck(workspace, url, to)).blocking).toContain(
        'Deployments brauchen einen Tarif. Wählen Sie unter Abrechnung einen aus, um wieder zu deployen. Alles, was schon läuft, läuft weiter.',
    );

    config({ 'daemon.commands_enabled': false });
    expect((await moveCheck(workspace, url, to)).blocking).toContain('Das Senden von Aufträgen an Maschinen ist in diesem Panel nicht aktiviert.');

    // Everywhere else it reads as it did.
    expect(await DaemonJobQueue.make().unavailable(await fresh(to), 'deploy')).toBe('Sending work to machines isn’t turned on for this panel.');
    config({ 'daemon.commands_enabled': true });
    await to.forceFill({ last_seen_at: now().subMinutes(10) }).save();
    expect(await DaemonJobQueue.make().unavailable(await fresh(to))).toBe(
        'new-box is offline, so it can’t take work right now. Check the machine is on and the ServerOS daemon is running.',
    );
});

test('nothing to move is a blocker', async () => {
    const [workspace, from, to] = await moveSetup();
    await to.forceFill({ inventory: { services: [] } }).save();

    const check = await moveCheck(workspace, workspace.url(`machines/${to.id}`), from);

    expect(check.ready).toBe(false);
    expect(check.blocking).toContain('Nothing on new-box was deployed by ServerOS, so there’s nothing to move.');
});

const MOVE_PUBLIC_KEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAImovekeymovekeymovekeymovekeymovekeymove serveros-backups';

function fakeMoveKeys(): void {
    app.instance(
        ReceiverKey.phpClass,
        new (class extends ReceiverKey {
            override async generate() {
                return { private: '-----BEGIN OPENSSH PRIVATE KEY-----\nmove-private\n-----END OPENSSH PRIVATE KEY-----\n', public: MOVE_PUBLIC_KEY };
            }
        })(),
    );
}

const moveJobs = (machine: Machine, kind: string): Promise<DaemonJob[]> =>
    DaemonJob.query().where('machine_id', machine.id).where('kind', kind).oldest().get() as Promise<DaemonJob[]>;

const actionJobs = async (machine: Machine, action: string, kind = 'service_action'): Promise<DaemonJob[]> => (await moveJobs(machine, kind)).filter((j) => jobIn(j).action === action);

const last = (jobs: DaemonJob[]): DaemonJob => jobs[jobs.length - 1];

const serviceOf = (job: DaemonJob): string => jobIn(job).service;

async function finishMoveJob(job: DaemonJob, state = 'succeeded', result: Bag = {}, error: string | null = null): Promise<void> {
    await job.forceFill({ state, result, error: error === null ? null : { message: error }, finished_at: now() }).save();
    await MachineMoves.make().jobFinished(await job.refresh());
}

const TO_SERVICES = [
    { key: 'docker:web2', name: 'serveros-shop-aaaaaaaaaaaa', kind: 'app', status: 'running', details: { managed: 'true', backup: 'tar' } },
    { key: 'docker:pg2', name: 'serveros-shopdb-postgres-1', kind: 'database', status: 'running', details: { managed: 'true', compose_project: 'serveros-shopdb', backup: 'pg_dumpall' } },
];

/** The destination reports its copies of the source's containers. */
async function destinationRuns(to: Machine): Promise<void> {
    await to.forceFill({ inventory: { services: TO_SERVICES, listeners: [], firewall: { backend: 'ufw', active: true } } }).save();
}

async function pastJob(machine: Machine, kind: string, job: Bag, minutesAgo: number): Promise<DaemonJob> {
    const record = await DaemonJob.query().create({ id: Str.uuid(), machine_id: machine.id, user_id: (await workspaceOf(machine)).owner_id, kind, state: 'succeeded', command: { job } });
    await record.forceFill({ created_at: now().subMinutes(minutesAgo) }).save();

    return record;
}

const MOVE_TUNNEL_ID = '0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0';

const tokenFor = (tunnel: string, secret: string): string => Buffer.from(JSON.stringify({ a: 'account', t: tunnel, s: secret })).toString('base64url');

const moveTunnelToken = (): string => tokenFor(MOVE_TUNNEL_ID, 'tunnel-secret');

/**
 * Finishes a job the way a machine does: reported to the gateway, which
 * runs everything that follows a finished job (and drops a tunnel's token).
 */
async function finishThroughGateway(job: DaemonJob, state = 'succeeded', result: Bag = {}): Promise<void> {
    const machine = (await job.related<Machine>('machine'))!;
    (
        await withHeaders({ 'X-Gateway-Secret': 'test-gateway-secret' }).postJson(`/api/gateway/machines/${machine.uid}/ingest`, {
            envelopes: [{ v: 1, kind: 'job_update', payload: { job_id: job.id, state, result } }],
        })
    ).assertOk();
}

/** Sends and restores every copy waiting, as both machines would: a restore can wait for others (files after databases). */
async function copyEverything(move: MachineMove): Promise<void> {
    for (let pass = 0; pass < 5; pass++) {
        const sending = await MachineMoveCopy.query().where('state', 'sending').get();
        const restoring = await MachineMoveCopy.query().where('state', 'restoring').get();
        if (sending.length === 0 && restoring.length === 0) return;
        for (const copy of sending) {
            await finishMoveJob(await jobOf(copy.backup_job_id), 'succeeded', {
                snapshot: `1700-move${copy.round}`,
                bytes: 2048,
                location: `sftp://203.0.113.20/moves/${move.id}/${copy.container}/1700-move${copy.round}`,
            });
        }
        for (const copy of restoring) await finishMoveJob(await jobOf(copy.restore_job_id));
    }
}

/** Finishes the deploy of every app of the move in the state. */
async function finishDeploys(state: string, finish: (job: DaemonJob) => Promise<void> = finishMoveJob): Promise<void> {
    for (const entry of await MachineMoveApp.query().where('state', state).get()) await finish(await jobOf(entry.deploy_job_id));
}

/** After a rollback's deploys, the destination says what it runs, then stops the move's copies there. */
async function stopDestinationCopies(move: MachineMove): Promise<void> {
    const to = (await Machine.query().findOrFail(move.to_machine_id)) as Machine;
    await to.forceFill({ inventory_scanned_at: now().addSecond(), last_seen_at: now() }).save();
    await tick();
    await finishStops(to);
}

/** The machines finish the switch-over's stops: the source's writers, and what uses the databases on the destination. */
async function finishStops(...machines: Machine[]): Promise<void> {
    for (const machine of machines) {
        for (const job of await actionJobs(machine, 'stop')) {
            if ((await job.refresh()).state === 'queued') await finishMoveJob(job);
        }
    }
}

/** The destination finishes every deploy it was sent. */
async function finishFirstDeploys(to: Machine): Promise<void> {
    for (const deploy of await moveJobs(to, 'deploy')) await finishMoveJob(deploy, 'succeeded', { commit: jobIn(deploy).commit ?? null });
}

async function moveToReady(before: Before | null = null): Promise<Ready> {
    fakeMoveKeys();
    const [workspace, from, to, url] = await moveSetup();
    if (before !== null) await before(from, to);
    (await send(workspace, `${url}/moves`, { to: to.id })).assertAccepted();
    const move = (await MachineMove.query().latest('id').first()) as MachineMove;

    await finishMoveJob((await moveJobs(to, 'backup_receiver'))[0], 'succeeded', { host_key: 'ssh-ed25519 AAAAhostkey' });
    await destinationRuns(to);
    await finishFirstDeploys(to);
    await copyEverything(move);

    return [workspace, from, to, url, await move.refresh()];
}

test('a move deploys every app on the destination without its domains, then copies its data over', async () => {
    fakeMoveKeys();
    const [workspace, from, to, url] = await moveSetup();

    const started = bag((await send(workspace, `${url}/moves`, { to: to.id })).assertAccepted());
    expect(started.state).toBe('copying');
    expect(started.apps.map((a: Bag) => a.name)).toEqual(['shop', 'shopdb']);
    expect(JSON.stringify(started)).not.toContain('move-private');
    expect(JSON.stringify(started)).not.toContain('hunter2-secret');

    const receiver = await moveJobs(to, 'backup_receiver');
    expect(receiver).toHaveLength(1);
    expect(jobIn(receiver[0]).public_keys).toEqual([MOVE_PUBLIC_KEY]);

    const deploys = await moveJobs(to, 'deploy');
    expect(deploys.map((j) => j.service)).toEqual(['shop', 'shopdb']);
    expect(jobIn(deploys[0]).domains).toEqual([]);
    expect(jobIn(deploys[0]).env.DB_PASSWORD).toBe('hunter2-secret');
    expect(((await Activity.query().where('action', 'machine.move_start').sole()) as Activity).meta).toMatchObject({ to: 'new-box', apps: 2 });

    // Nothing is sent until the receiver is ready and the apps are deployed.
    expect(await moveJobs(from, 'backup_to')).toEqual([]);
    await finishMoveJob(receiver[0], 'succeeded', { host_key: 'ssh-ed25519 AAAAhostkey' });
    await finishFirstDeploys(to);

    const sends = await moveJobs(from, 'backup_to');
    const move = (await MachineMove.query().sole()) as MachineMove;
    expect(sends.map(serviceOf)).toEqual(['docker:web', 'docker:pg']);
    expect(jobIn(sends[0])).toMatchObject({ reason: 'move', prefix: `moves/${move.id}` });
    expect(jobIn(sends[0]).destination).toMatchObject({ type: 'sftp', host: '203.0.113.20', user: 'serveros-backups', host_key: 'ssh-ed25519 AAAAhostkey' });

    // The destination hasn't reported its containers yet, so it's asked to look again.
    await copyEverything(move);
    expect(await moveJobs(to, 'restore')).toEqual([]);
    expect(await moveJobs(to, 'discover')).not.toEqual([]);

    await destinationRuns(to);
    await tick();
    const restores = await moveJobs(to, 'restore');
    expect(restores.map(serviceOf)).toEqual(['docker:web2', 'docker:pg2']);
    expect(jobIn(restores[0])).toMatchObject({ snapshot: '1700-move1', received: `moves/${move.id}/serveros-shop-aaaaaaaaaaaa/1700-move1` });

    await copyEverything(move);
    expect((await move.refresh()).state).toBe('ready');

    const now_ = bag((await read(workspace, `${url}/moves/${move.id}`)).assertOk());
    expect(now_.can).toMatchObject({ switch: true, cancel: true, rollBack: false });
    expect(now_.apps[0].copies[0]).toMatchObject({ state: 'copied', bytes: 2048 });
});

test('switching over stops the source’s writers, copies the data again and gives the apps their domains', async () => {
    const [workspace, from, to, url, move] = await moveToReady();

    (await send(workspace, `${url}/moves/${move.id}/switch`)).assertOk().assertJsonPath('state', 'switching');

    // The database keeps running so it can be dumped; the app stops first.
    const stops = await moveJobs(from, 'service_action');
    expect(stops).toHaveLength(1);
    expect(jobIn(stops[0])).toMatchObject({ service: 'docker:web', action: 'stop' });
    expect(await moveJobs(from, 'backup_to')).toHaveLength(2);

    // On the destination, the app that uses the database stops too, so the restore has the database to itself.
    const quiet = await moveJobs(to, 'service_action');
    expect(quiet).toHaveLength(1);
    expect(jobIn(quiet[0])).toMatchObject({ service: 'docker:web2', action: 'stop' });

    await finishMoveJob(stops[0]);
    expect(await moveJobs(from, 'backup_to')).toHaveLength(2);
    await finishMoveJob(quiet[0]);
    expect(await moveJobs(from, 'backup_to')).toHaveLength(4);
    await copyEverything(move);

    const withDomains = (await moveJobs(to, 'deploy')).filter((j) => (jobIn(j).domains ?? []).length > 0);
    expect(withDomains).toHaveLength(1);
    expect(jobIn(withDomains[0]).domains).toEqual(['shop.example.com']);

    await finishDeploys('deploying_domains');
    // The key is taken off, and counts as gone once the destination says so.
    const revoke = last(await moveJobs(to, 'backup_receiver'));
    expect((await move.refresh()).toArray()).toMatchObject({ state: 'switched', receiver_state: 'revoking' });
    expect(jobIn(revoke).public_keys).toEqual([]);
    await finishMoveJob(revoke);
    expect((await move.refresh()).receiver_state).toBe('revoked');

    const seen = bag(await read(workspace, `${url}/moves/${move.id}`));
    expect(seen.domains).toEqual(['shop.example.com']);
    expect(seen.to.address).toBe('203.0.113.20');

    (await send(workspace, `${url}/moves/${move.id}/finish`)).assertOk().assertJsonPath('state', 'completed');
    expect(await Activity.query().where('action', 'machine.move_finish').exists()).toBe(true);
    expect(await DaemonJob.query().where('kind', 'service_remove').exists()).toBe(false);
});

test('rolling back starts the source’s apps again and takes the domains off the destination', async () => {
    const [workspace, from, to, url, move] = await moveToReady();
    (await send(workspace, `${url}/moves/${move.id}/switch`)).assertOk();
    await finishStops(from, to);
    await copyEverything(move);
    await finishDeploys('deploying_domains');
    const deploysBefore = (await moveJobs(to, 'deploy')).length;

    (await send(workspace, `${url}/moves/${move.id}/rollback`)).assertOk().assertJsonPath('state', 'rolling_back');

    const starts = await actionJobs(from, 'start');
    const redeploys = (await moveJobs(to, 'deploy')).slice(deploysBefore);
    expect(starts.map(serviceOf)).toEqual(['docker:web']);
    expect(redeploys.map((j) => [j.service, jobIn(j).domains])).toEqual([['shop', []], ['shopdb', []]]);

    // Rolled back once the source's apps have started and the destination's copies lost their domains.
    await finishMoveJob(starts[0]);
    expect((await move.refresh()).state).toBe('rolling_back');
    for (const redeploy of redeploys) await finishMoveJob(redeploy);
    await stopDestinationCopies(move);
    expect((await move.refresh()).toArray()).toMatchObject({ state: 'rolled_back', error: null });
    expect(await MachineMoves.active(from)).toBeNull();
    expect(await Activity.query().where('action', 'machine.move_rollback').exists()).toBe(true);
});

test('a failed copy stops the move until it’s tried again', async () => {
    fakeMoveKeys();
    const [workspace, from, to, url] = await moveSetup();
    (await send(workspace, `${url}/moves`, { to: to.id })).assertAccepted();
    const move = (await MachineMove.query().sole()) as MachineMove;
    await finishMoveJob((await moveJobs(to, 'backup_receiver'))[0], 'succeeded', { host_key: 'k' });
    await destinationRuns(to);
    await finishFirstDeploys(to);
    for (const copy of await MachineMoveCopy.query().get()) {
        await finishMoveJob(await jobOf(copy.backup_job_id), 'succeeded', { snapshot: '1700-move1', location: `sftp://203.0.113.20/moves/${move.id}/${copy.container}/1700-move1` });
    }
    await finishMoveJob((await moveJobs(to, 'restore'))[0], 'failed', {}, 'files.tar.gz does not match its checksum; the snapshot is damaged');

    const seen = bag(await read(workspace, `${url}/moves/${move.id}`));
    expect(seen.state).toBe('failed');
    expect(seen.error).toContain('does not match its checksum');
    expect(seen.can).toMatchObject({ retry: true, cancel: true, switch: false });

    (await send(workspace, `${url}/moves/${move.id}/retry`)).assertOk().assertJsonPath('state', 'copying');
    expect(await moveJobs(to, 'restore')).toHaveLength(3);
    expect(await moveJobs(from, 'backup_to')).toHaveLength(2);
});

test('the tick picks up a finish it missed and fails a job that’s gone', async () => {
    fakeMoveKeys();
    const [workspace, , to, url] = await moveSetup();
    (await send(workspace, `${url}/moves`, { to: to.id })).assertAccepted();
    const move = (await MachineMove.query().sole()) as MachineMove;

    const receiver = (await moveJobs(to, 'backup_receiver'))[0];
    await receiver.forceFill({ state: 'succeeded', result: { host_key: 'k' }, finished_at: now() }).save();
    await DaemonJob.query().whereKey((await moveJobs(to, 'deploy'))[0].id).delete();

    await tick();

    expect((await move.refresh()).toArray()).toMatchObject({ receiver_state: 'ready', state: 'failed' });
    expect(move.error).toContain('The job is gone');
});

const appStates = (move: MachineMove): Promise<string[]> => MachineMoveApp.query().where('machine_move_id', move.id).orderBy('name').pluck<string>('state');

test('cancelling takes the key back and removes what the move deployed on the destination, once it has', async () => {
    fakeMoveKeys();
    const [workspace, from, to, url] = await moveSetup();
    (await send(workspace, `${url}/moves`, { to: to.id })).assertAccepted();
    (await send(workspace, `${url}/moves`, { to: to.id })).assertConflict().assertJsonPath('error', 'A move from old-box is already under way.');
    const move = (await MachineMove.query().sole()) as MachineMove;

    (await send(workspace, `${url}/moves/${move.id}/cancel`)).assertOk().assertJsonPath('state', 'cancelled');
    (await send(workspace, `${url}/moves/${move.id}/switch`)).assertConflict();

    expect((await move.refresh()).receiver_state).toBe('revoking');
    expect(jobIn(last(await moveJobs(to, 'backup_receiver'))).public_keys).toEqual([]);
    expect(await MachineMoves.active(from)).toBeNull();
    expect(await appStates(move)).toEqual(['removing', 'removing']);

    // The deploys are still on their way, so nothing is removed yet; nothing ever is on the source.
    expect(await DaemonJob.query().where('kind', 'service_remove').exists()).toBe(false);
    for (const deploy of await moveJobs(to, 'deploy')) await finishMoveJob(deploy);
    // Then only once the destination has said what it runs since they finished.
    expect(await DaemonJob.query().where('kind', 'service_remove').exists()).toBe(false);
    await destinationRuns(to);
    await to.forceFill({ inventory_scanned_at: now().addSecond() }).save();
    await tick();

    const removes = await moveJobs(to, 'service_remove');
    expect(removes.map((j) => [serviceOf(j), jobIn(j).delete_data])).toEqual([['docker:web2', true], ['docker:pg2', true]]);
    expect(await moveJobs(from, 'service_remove')).toEqual([]);
    expect(await appStates(move)).toEqual(['removing', 'removing']);

    // Removed once the destination says each removal went through.
    for (const remove of removes) await finishThroughGateway(remove);
    expect(await appStates(move)).toEqual(['removed', 'removed']);
});

test('a removal the destination fails is tried again after its next scan, then left to the user', async () => {
    fakeMoveKeys();
    const [workspace, , to, url] = await moveSetup();
    (await send(workspace, `${url}/moves`, { to: to.id })).assertAccepted();
    const move = (await MachineMove.query().sole()) as MachineMove;
    (await send(workspace, `${url}/moves/${move.id}/cancel`)).assertOk();
    for (const deploy of await moveJobs(to, 'deploy')) await finishMoveJob(deploy);
    await destinationRuns(to);
    // A minute later the destination reports what it runs.
    const scan = async () => {
        travel(1).minutes();
        await to.forceFill({ inventory_scanned_at: now(), last_seen_at: now() }).save();
        await tick();
    };
    const shop = async () => (await MachineMoveApp.query().where('name', 'shop').sole()) as MachineMoveApp;
    const removesOf = async () => (await moveJobs(to, 'service_remove')).filter((j) => serviceOf(j) === 'docker:web2');
    await scan();

    for (const attempt of [1, 2, 3]) {
        expect(await removesOf()).toHaveLength(attempt);
        travel(1).minutes();
        await finishMoveJob((await removesOf())[attempt - 1], 'failed', {}, 'device or resource busy');
        // Not removed: it waits for the destination to say what's left, then tries again.
        expect((await shop()).state).toBe(attempt < 3 ? 'removing' : 'failed');
        await scan();
    }

    expect(await removesOf()).toHaveLength(3);
    expect((await shop()).error).toBe('shop couldn’t be removed from new-box: device or resource busy Remove it from new-box’s page.');
});

test('a move keeps the destination’s other receiver keys, and is only seen from its own workspace', async () => {
    fakeMoveKeys();
    const [workspace, from, to, url] = await moveSetup();
    await new BackupDestination()
        .forceFill({ workspace_id: workspace.id, name: 'old-box backups', type: 'machine', machine_id: to.id, public_key: 'ssh-ed25519 AAAAotherkey', status: 'ready' })
        .save();

    (await send(workspace, `${url}/moves`, { to: to.id })).assertAccepted();
    expect(jobIn((await moveJobs(to, 'backup_receiver'))[0]).public_keys).toEqual(['ssh-ed25519 AAAAotherkey', MOVE_PUBLIC_KEY]);

    const move = (await MachineMove.query().sole()) as MachineMove;

    // Backups changing the destination's receiver keep the move's key while it sends.
    await BackupReceivers.make().sync(to, await ownerOf(workspace));
    expect(jobIn(last(await moveJobs(to, 'backup_receiver'))).public_keys).toEqual(['ssh-ed25519 AAAAotherkey', MOVE_PUBLIC_KEY]);

    const stranger = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    (await read(stranger, stranger.url(`machines/${from.id}/moves/${move.id}`))).assertNotFound();

    (await actingAs(await ownerOf(workspace)).get(`${url}/settings`)).assertInertia((page) => page.where('move.id', move.id).where('move.state', 'copying'));
});

test('ports ServerOS opened on the source are opened on the destination before the move is ready', async () => {
    const [workspace, , to, url, move] = await moveToReady(async (from) => {
        await pastJob(from, 'firewall_rule', { type: 'firewall_rule', action: 'open', rule: '8080/tcp' }, 30);
        await pastJob(from, 'firewall_rule', { type: 'firewall_rule', action: 'open', rule: '9000/udp' }, 20);
        await pastJob(from, 'firewall_rule', { type: 'firewall_rule', action: 'close', rule: '9000/udp' }, 10);
    });

    expect(bag(await read(workspace, `${url}/machine-file`)).firewall).toEqual({ opened: ['8080/tcp'] });

    // Everything else is copied, but the port is still opening.
    const opening = await moveJobs(to, 'firewall_rule');
    expect(move.state).toBe('copying');
    expect(opening.map(jobIn)).toEqual([{ type: 'firewall_rule', action: 'open', rule: '8080/tcp' }]);

    await finishMoveJob(opening[0]);
    expect((await move.refresh()).state).toBe('ready');
    expect((await shown(move)).firewall).toEqual([{ rule: '8080/tcp', state: 'opened', error: null }]);
});

async function withMoveTunnel(from: Machine): Promise<void> {
    await from.forceFill({ tunnel: { provider: 'cloudflare', tunnel_id: MOVE_TUNNEL_ID, state: 'connected', plain_http: true, since: now().toIso8601String() } }).save();
    // As the gateway leaves it: the token isn't kept once the tunnel has started.
    await pastJob(from, 'tunnel', { type: 'tunnel', action: 'up' }, 60);
}

test('a Cloudflare Tunnel moves at the switch-over with the token pasted then, and goes back on a rollback', async () => {
    fakeMoveKeys();
    {
        const [workspace, from, to, url] = await moveSetup();
        await withMoveTunnel(from);
        const warnings = (await moveCheck(workspace, url, to)).warnings.join('\n');
        expect(warnings).toContain('Cloudflare Tunnel moves to new-box with its token');
        expect(warnings).not.toContain('Point shop.example.com');
        expect((await read(workspace, `${url}/machine-file`)).getContent()).toContain(MOVE_TUNNEL_ID);
    }

    const [workspace, from, to, url, move] = await moveToReady(withMoveTunnel);
    expect((await shown(move)).asksTunnelToken).toBe(true);

    // No token, or another tunnel's: nothing is stopped.
    (await send(workspace, `${url}/moves/${move.id}/switch`)).assertConflict().assertJsonPath('error', 'Paste the token of old-box’s Cloudflare Tunnel, so the tunnel moves with the apps.');
    (await send(workspace, `${url}/moves/${move.id}/switch`, { tunnel_token: tokenFor('11111111-2222-3333-4444-555555555555', 'x') }))
        .assertConflict()
        .assertJsonPath('error', 'That token is for another tunnel, not the one on old-box.');
    expect(await moveJobs(from, 'service_action')).toEqual([]);

    // The whole install command works as well as the token.
    (await send(workspace, `${url}/moves/${move.id}/switch`, { tunnel_token: `sudo cloudflared service install ${moveTunnelToken()}` })).assertOk();
    expect((await move.refresh()).tunnel_token).toBe(moveTunnelToken());
    expect(String((await db().selectFrom('machine_moves').select('tunnel_token').executeTakeFirst())?.tunnel_token)).not.toContain(moveTunnelToken());
    await finishStops(from, to);
    await copyEverything(move);
    await finishDeploys('deploying_domains');

    // Started on the destination first, so traffic always has somewhere to go.
    const up = await moveJobs(to, 'tunnel');
    expect((await move.refresh()).state).toBe('switching');
    expect(up.map(jobIn)).toEqual([{ type: 'tunnel', action: 'up', token: moveTunnelToken() }]);
    expect(JSON.stringify(await shown(move))).not.toContain('tunnel-secret');
    await finishMoveJob(up[0]);
    const down = last(await moveJobs(from, 'tunnel'));
    expect(jobIn(down)).toEqual({ type: 'tunnel', action: 'down' });
    await finishMoveJob(down);
    expect((await move.refresh()).toArray()).toMatchObject({ state: 'switched', tunnel: { state: 'moved', job: null, tries: 0 } });

    // Back on the source first, then off the destination, which is waited for.
    (await send(workspace, `${url}/moves/${move.id}/rollback`)).assertOk();
    const back = last(await moveJobs(from, 'tunnel'));
    expect(jobIn(back)).toEqual({ type: 'tunnel', action: 'up', token: moveTunnelToken() });
    expect(await moveJobs(to, 'tunnel')).toHaveLength(1);
    await finishMoveJob(back);
    await finishDeploys('removing_domains');
    const leave = last(await moveJobs(to, 'tunnel'));
    expect(jobIn(leave)).toEqual({ type: 'tunnel', action: 'down' });
    expect((await move.refresh()).tunnel?.state).toBe('leaving');
    for (const start of await actionJobs(from, 'start')) await finishMoveJob(start);
    expect((await move.refresh()).state).toBe('rolling_back');

    await finishMoveJob(leave);
    await stopDestinationCopies(move);
    expect((await move.refresh()).toArray()).toMatchObject({ state: 'rolled_back', error: null });
    expect(move.tunnel?.state).toBe('returned');
    expect(move.tunnel_token).toBeNull();
});

const queuedTunnel = async (machine: Machine): Promise<DaemonJob> =>
    (await DaemonJob.query().where('machine_id', machine.id).where('kind', 'tunnel').where('state', 'queued').sole()) as DaemonJob;

test('a tunnel stop the destination fails is tried again, then reported, so the rollback ends', async () => {
    const [workspace, from, to, url, move] = await moveSwitched(withMoveTunnel, { tunnel_token: moveTunnelToken() });
    (await send(workspace, `${url}/moves/${move.id}/rollback`)).assertOk();
    await finishMoveJob(await queuedTunnel(from));
    await finishDeploys('removing_domains');
    for (const start of await actionJobs(from, 'start')) await finishMoveJob(start);
    const downs = () => actionJobs(to, 'down', 'tunnel');

    for (const attempt of [1, 2, 3]) {
        expect(await downs()).toHaveLength(attempt);
        expect((await move.refresh()).state).toBe('rolling_back');
        await finishMoveJob((await downs())[attempt - 1], 'failed', {}, 'cloudflared is busy');
    }

    await stopDestinationCopies(move);
    expect(await downs()).toHaveLength(3);
    expect((await move.refresh()).state).toBe('rolled_back');
    expect(move.error).toBe('The Cloudflare Tunnel couldn’t be stopped on new-box, so it may still answer for the domains there. Stop it from new-box’s page.');
});

test('a tunnel step that failed is sent again when the move is tried again', async () => {
    const [workspace, from, to, url, move] = await moveToReady(withMoveTunnel);
    (await send(workspace, `${url}/moves/${move.id}/switch`, { tunnel_token: moveTunnelToken() })).assertOk();
    await finishStops(from, to);
    await copyEverything(move);
    await finishDeploys('deploying_domains');
    await finishMoveJob((await moveJobs(to, 'tunnel'))[0], 'failed', {}, 'cloudflared failed to start');
    expect((await move.refresh()).state).toBe('failed');
    expect(move.error).toContain('cloudflared failed to start');

    (await send(workspace, `${url}/moves/${move.id}/retry`)).assertOk().assertJsonPath('state', 'switching');

    const ups = await moveJobs(to, 'tunnel');
    expect(ups).toHaveLength(2);
    expect(jobIn(ups[1])).toEqual({ type: 'tunnel', action: 'up', token: moveTunnelToken() });
    await finishMoveJob(ups[1]);
    await finishMoveJob(await queuedTunnel(from));
    expect((await move.refresh()).state).toBe('switched');
});

/** Takes a ready move through the switch-over until the destination serves the domains. `body` is what the switch-over is sent with. */
async function moveSwitched(before: Before | null = null, body: Bag = {}): Promise<Ready> {
    const [workspace, from, to, url, move] = await moveToReady(before);
    (await send(workspace, `${url}/moves/${move.id}/switch`, body)).assertOk();
    await finishStops(from, to);
    await copyEverything(move);
    await finishDeploys('deploying_domains');
    // A tunnel moves: started on the destination, then stopped on the source.
    for (const machine of [to, from]) {
        for (const job of await moveJobs(machine, 'tunnel')) {
            if (job.state === 'queued') await finishMoveJob(job);
        }
    }
    expect((await move.refresh()).state).toBe('switched');

    return [workspace, from, to, url, move];
}

/** The gateway turns down the jobs `refuse` picks, as it does for a machine that just dropped. */
function refuseJobs(refuse: (job: Bag) => boolean): void {
    // The queue keeps the gateway it was made with.
    app.forgetInstance(DaemonJobQueue.phpClass);
    app.instance(
        'App\\Support\\DaemonGatewayClient',
        new (class extends DaemonGatewayClient {
            override async dispatch(...args: Parameters<DaemonGatewayClient['dispatch']>): Promise<void> {
                if (refuse((args[2].job ?? {}) as Bag)) throw new RuntimeException('The daemon is offline.');
                await super.dispatch(...args);
            }
        })(),
    );
}

test('people who can’t manage machines can’t start, follow or change a move', async () => {
    const [workspace, , to, url, move] = await moveToReady();
    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: 'viewer' });
    const sent = await DaemonJob.query().count();

    (await actingAs(viewer).postJson(`${url}/moves`, { to: to.id })).assertForbidden();
    (await actingAs(viewer).getJson(`${url}/moves/${move.id}`)).assertForbidden();
    for (const step of ['switch', 'rollback', 'finish', 'cancel', 'retry']) (await actingAs(viewer).postJson(`${url}/moves/${move.id}/${step}`)).assertForbidden();

    expect((await move.refresh()).state).toBe('ready');
    expect(await MachineMove.query().count()).toBe(1);
    expect(await DaemonJob.query().count()).toBe(sent);
});

test('a switch-over the source drops halfway through records every stop, fails, and rolls back starting them all', async () => {
    const [workspace, from, , url, move] = await moveToReady((machine) =>
        moveFound(machine, 'worker', { name: 'serveros-shopdb-worker-1', status: 'running', details: { managed: 'true', compose_project: 'serveros-shopdb' } }),
    );
    refuseJobs((job) => job.action === 'stop' && job.service === 'docker:worker');

    (await send(workspace, `${url}/moves/${move.id}/switch`)).assertOk();

    // The first stop went out; the second was refused. Both are on record, and the move stopped.
    const stops = await moveJobs(from, 'service_action');
    expect(stops.map((j) => [serviceOf(j), j.state])).toEqual([['docker:web', 'queued'], ['docker:worker', 'refused']]);
    expect((await move.refresh()).state).toBe('failed');
    expect(move.stopped?.map((s) => s.key)).toEqual(['docker:web', 'docker:worker']);
    expect(move.error).toContain('couldn’t be stopped');
    expect((await shown(move)).can).toMatchObject({ rollBack: true, retry: true, switch: false });

    refuseJobs(() => false);
    (await send(workspace, `${url}/moves/${move.id}/rollback`)).assertOk().assertJsonPath('state', 'rolling_back');
    // The web stop is still on its way, so only the worker starts now.
    expect((await actionJobs(from, 'start')).map(serviceOf)).toEqual(['docker:worker']);
    await finishMoveJob(stops[0]);
    const starts = await actionJobs(from, 'start');
    expect(starts.map(serviceOf)).toEqual(['docker:worker', 'docker:web']);

    for (const start of starts) await finishMoveJob(start);
    await stopDestinationCopies(move);
    expect((await move.refresh()).state).toBe('rolled_back');
});

test('a switch-over that can’t record its stops sends none of them', async () => {
    const [workspace, from, , , move] = await moveToReady();
    // Something in the switch-over's transaction fails after the stop was queued.
    listening = true;
    MachineMove.saving((m: MachineMove) => {
        if (listening && m.state === 'switching') throw new RuntimeException('The database went away.');
    });

    await expect(MachineMoves.make().switchOver(move, await ownerOf(workspace))).rejects.toThrow('The database went away.');

    expect((await move.refresh()).state).toBe('ready');
    expect(move.stopped).toBeNull();
    expect(await moveJobs(from, 'service_action')).toEqual([]);
    Http.assertNotSent((request: ClientRequest) => request.body().includes('"action":"stop"'));
});

test('a stop the source never answers fails the switch-over instead of waiting for ever', async () => {
    const [workspace, from, , url, move] = await moveToReady();
    (await send(workspace, `${url}/moves/${move.id}/switch`)).assertOk();
    const stop = (await moveJobs(from, 'service_action'))[0];

    await tick();
    expect((await move.refresh()).state).toBe('switching');

    await DaemonJob.query().whereKey(stop.id).update({ updated_at: now().subMinutes(DaemonJob.STALE_AFTER_MINUTES + 1) });
    await tick();
    expect((await move.refresh()).state).toBe('failed');
    expect(move.error).toContain('couldn’t be stopped');
});

test('rolling back while the source is offline starts its apps once it’s back', async () => {
    const [workspace, from, to, url, move] = await moveSwitched();
    await from.forceFill({ last_seen_at: now().subMinutes(10) }).save();

    (await send(workspace, `${url}/moves/${move.id}/rollback`))
        .assertOk()
        .assertJsonPath('state', 'rolling_back')
        .assertJsonPath('error', 'old-box is offline. Its apps are started once it’s back.');
    expect(await actionJobs(from, 'start')).toEqual([]);
    await finishDeploys('removing_domains');

    // Still offline: still waiting, and a machine can't be removed or moved again meanwhile.
    await tick();
    expect((await move.refresh()).state).toBe('rolling_back');
    expect(await MachineMoves.busy(from, to)).toBe('A move from old-box is already under way.');

    await from.forceFill({ last_seen_at: now() }).save();
    await tick();
    const starts = await actionJobs(from, 'start');
    expect(starts).toHaveLength(1);
    await finishMoveJob(starts[0]);
    await stopDestinationCopies(move);
    expect((await move.refresh()).toArray()).toMatchObject({ state: 'rolled_back', error: null });
});

test('a start the source tries and fails is reported, and doesn’t hold the rollback', async () => {
    const [workspace, from, , url, move] = await moveSwitched();
    (await send(workspace, `${url}/moves/${move.id}/rollback`)).assertOk();
    await finishDeploys('removing_domains');

    await finishMoveJob(last(await moveJobs(from, 'service_action')), 'failed', {}, 'No such container');

    await stopDestinationCopies(move);
    expect((await move.refresh()).state).toBe('rolled_back');
    expect(move.error).toContain('docker:web: No such container');
});

test('a daemon older than v0.1.1-pre.60 blocks a move with data, and so does a panel that turns the data steps off', async () => {
    const [workspace, , to, url] = await moveSetup();
    const old = 'new-box’s daemon is too old to receive apps’ data. It updates itself, or run “sudo serverosd update” on it.';
    // The first release that restores what another machine sent (serveroshq/daemon#33).
    expect(getConfig('daemon.move_since')).toBe('0.1.1-pre.60');
    await to.forceFill({ daemon_version: 'v0.1.1-pre.59' }).save();

    const check = await moveCheck(workspace, url, to);
    expect(check.ready).toBe(false);
    expect(check.blocking).toContain(old);
    (await send(workspace, `${url}/moves`, { to: to.id })).assertConflict().assertJsonPath('error', old);

    await to.forceFill({ daemon_version: 'v0.1.1-pre.60' }).save();
    expect((await moveCheck(workspace, url, to)).ready).toBe(true);

    config({ 'daemon.move_since': '' });
    expect((await moveCheck(workspace, url, to)).blocking).toContain(old);
    expect(await MachineMove.query().exists()).toBe(false);
});

test('a machine moves one way at a time, and the database refuses a second move from it', async () => {
    fakeMoveKeys();
    const [workspace, from, to] = await moveSetup();
    const owner = await ownerOf(workspace);
    const third = await MachineFactory.new().for(workspace).create({ name: 'spare-box' });
    const move = await MachineMoves.make().start(from, to, owner);

    expect(await MachineMoves.busy(to, from)).toBe('old-box is moving its apps to new-box. Finish that move first.');
    expect(await MachineMoves.busy(third, from)).toBe('old-box is moving its apps to new-box. Finish that move first.');
    expect(await MachineMoves.busy(to, third)).toBe('new-box is receiving apps from old-box. Finish that move first.');
    // One move into a machine at a time, so two can't deploy the same app name or port there.
    expect(await MachineMoves.busy(third, to)).toBe('new-box is receiving apps from old-box. Finish that move first.');
    expect((await moveCheck(workspace, workspace.url(`machines/${to.id}`), from)).blocking).toContain('old-box is moving its apps to new-box. Finish that move first.');

    // Two starts that both got past the checks: only one row can be under way.
    const second = transaction(() => MachineMove.query().create({ workspace_id: workspace.id, from_machine_id: from.id, to_machine_id: third.id, state: 'copying' }));
    await expect(second).rejects.toSatisfy(isUniqueViolation);

    await MachineMoves.make().cancel(move, owner);
    expect((await move.refresh()).active_from).toBeNull();
    expect(await MachineMoves.busy(to, from)).toBeNull();
});

test('neither machine can be removed while a move between them is under way', async () => {
    const [workspace, from, to, , move] = await moveToReady();
    const owner = await ownerOf(workspace);

    (await actingAs(owner).delete(workspace.url(`machines/${to.id}`))).assertRedirect();
    (await actingAs(owner).delete(workspace.url(`machines/${from.id}`))).assertRedirect();

    expect(await Machine.query().whereKey([from.id, to.id]).count()).toBe(2);
    expect(await move.fresh()).not.toBeNull();
    expect(await MachineMoves.blocksRemoval(to)).toBe('A move from old-box to new-box is under way. Finish, roll back or cancel it before removing new-box.');

    await MachineMoves.make().cancel(move, owner);
    (await actingAs(owner).delete(workspace.url(`machines/${to.id}`))).assertRedirect();
    expect(await Machine.query().whereKey(to.id).exists()).toBe(false);
});

const shopSettings = async (machine: Machine): Promise<Bag> => ((await machine.refresh()).app_settings as Bag).shop;

test('pushes and deploy hooks follow the apps to the destination, and come back on a rollback', async () => {
    let hooked!: AppDeployHook;
    const [workspace, from, to, url, move] = await moveToReady(async (machine) => {
        await machine.forceFill({ app_settings: { shop: { deploy_on_push: true, branch: 'main', push_only_newest: false } } }).save();
        hooked = (await AppDeployHook.query().forceCreate({ machine_id: machine.id, service: 'shop', token_hash: Str.random(64), hint: 'abcd' })) as AppDeployHook;
    });

    // While switching, a push can't start the stopped app on the source.
    (await send(workspace, `${url}/moves/${move.id}/switch`)).assertOk();
    expect((await shopSettings(from)).deploy_on_push).toBe(false);
    expect((await hooked.refresh()).machine_id).toBe(from.id);

    await finishStops(from, to);
    await copyEverything(move);
    await finishDeploys('deploying_domains');

    // Switched: the destination answers pushes and the deploy hook.
    expect((await move.refresh()).state).toBe('switched');
    expect(await shopSettings(to)).toMatchObject({ deploy_on_push: true, branch: 'main', push_only_newest: false });
    expect((await hooked.refresh()).machine_id).toBe(to.id);

    (await send(workspace, `${url}/moves/${move.id}/rollback`)).assertOk();
    expect((await shopSettings(from)).deploy_on_push).toBe(true);
    expect((await shopSettings(to)).deploy_on_push).toBe(false);
    expect((await hooked.refresh()).machine_id).toBe(from.id);
});

test('a move with a tunnel goes over and back as the machines report to the gateway', async () => {
    const [workspace, from, to, url, move] = await moveToReady(withMoveTunnel);
    (await send(workspace, `${url}/moves/${move.id}/switch`, { tunnel_token: moveTunnelToken() })).assertOk();
    await finishThroughGateway((await moveJobs(from, 'service_action'))[0]);
    await finishThroughGateway((await moveJobs(to, 'service_action'))[0]);
    await copyEverything(move);
    await finishDeploys('deploying_domains', finishThroughGateway);

    // The gateway drops the token from the job it finishes; the move still has it.
    const up = await queuedTunnel(to);
    await finishThroughGateway(up, 'succeeded', { tunnel: { state: 'connected', tunnel_id: MOVE_TUNNEL_ID, plain_http: true } });
    expect(jobIn(await up.refresh())).not.toHaveProperty('token');
    expect((await move.refresh()).tunnel_token).toBe(moveTunnelToken());
    await finishThroughGateway(await queuedTunnel(from));
    expect((await move.refresh()).toArray()).toMatchObject({ state: 'switched', receiver_state: 'revoking' });

    await finishThroughGateway(last(await moveJobs(to, 'backup_receiver')));
    expect((await move.refresh()).receiver_state).toBe('revoked');

    // Back again: the token the move kept starts the tunnel on the source.
    (await send(workspace, `${url}/moves/${move.id}/rollback`)).assertOk();
    const back = await queuedTunnel(from);
    expect(jobIn(back).token).toBe(moveTunnelToken());
    await finishThroughGateway(back);
    await finishDeploys('removing_domains', finishThroughGateway);
    for (const start of await queuedMoveJobs(from, 'service_action')) await finishThroughGateway(start);
    expect((await move.refresh()).state).toBe('rolling_back');
    await finishThroughGateway(await queuedTunnel(to));

    await stopDestinationCopies(move);
    expect((await move.refresh()).toArray()).toMatchObject({ state: 'rolled_back', error: null });
    expect(move.tunnel_token).toBeNull();
    expect((await DaemonJob.query().where('kind', 'tunnel').get()).some((j) => 'token' in jobIn(j))).toBe(false);
});

test('moves are off unless the panel turns them on, but the check, the file and a move under way still work', async () => {
    const [workspace, from, to, url, move] = await moveToReady();
    const owner = await ownerOf(workspace);
    config({ 'serveros.moves': false });

    (await send(workspace, workspace.url(`machines/${to.id}/moves`), { to: from.id })).assertNotFound();
    await expect(MachineMoves.make().start(to, from, owner)).rejects.toThrow('Moving apps isn’t turned on for this panel.');
    (await send(workspace, `${url}/move-check`, { to: to.id })).assertOk();
    (await read(workspace, `${url}/machine-file`)).assertOk();
    (await actingAs(owner).get(`${url}/settings`)).assertInertia((page) => page.where('movesEnabled', false).where('move.id', move.id));

    (await send(workspace, `${url}/moves/${move.id}/cancel`)).assertOk().assertJsonPath('state', 'cancelled');
    expect(await MachineMove.query().count()).toBe(1);
});

test('with moves set to staff, only the panel’s admins see and start them', async () => {
    const [workspace, from, to, url] = await moveSetup();
    const owner = await ownerOf(workspace);
    config({ 'serveros.moves': 'staff' });

    (await actingAs(owner).get(`${url}/settings`)).assertInertia((page) => page.where('movesEnabled', false));
    (await send(workspace, `${url}/moves`, { to: to.id })).assertNotFound();
    await expect(MachineMoves.make().start(from, to, owner)).rejects.toThrow('Moving apps isn’t turned on for this panel.');

    await owner.forceFill({ is_admin: true, two_factor_confirmed_at: now() }).save();
    expect(MachineMoves.enabled(await owner.refresh())).toBe(true);
    expect(MachineMoves.enabled(null)).toBe(false);
    (await actingAs(owner).get(`${url}/settings`)).assertInertia((page) => page.where('movesEnabled', true));
});

pestTest(
    'moves read the setting as people write it in .env',
    { true: [true, true], 'the word true': ['true', true], false: [false, false], unset: [null, false], 'the word false': ['false', false] },
    (setting, on) => {
        config({ 'serveros.moves': setting });

        expect(MachineMoves.enabled()).toBe(on);
    },
);

test('an app with data the move can’t copy can’t move', async () => {
    const [workspace, from, to, url] = await moveSetup();
    await moveFound(from, 'mongo', { name: 'serveros-shopdb-mongo-1', kind: 'database', status: 'running', details: { managed: 'true', compose_project: 'serveros-shopdb', backup: 'mongodump' } });

    const check = await moveCheck(workspace, url, to);

    expect(check.ready).toBe(false);
    expect(check.blocking).toContain('shopdb keeps data ServerOS can’t copy to another machine yet (mongodump), so it can’t be moved.');
    (await send(workspace, `${url}/moves`, { to: to.id })).assertConflict();
    expect(await MachineMove.query().exists()).toBe(false);
});

test('a copy whose container never shows up on the destination fails instead of waiting for ever', async () => {
    fakeMoveKeys();
    const [workspace, , to, url] = await moveSetup();
    (await send(workspace, `${url}/moves`, { to: to.id })).assertAccepted();
    const move = (await MachineMove.query().sole()) as MachineMove;
    await finishMoveJob((await moveJobs(to, 'backup_receiver'))[0], 'succeeded', { host_key: 'k' });
    // The destination runs something else: a container named differently.
    await to.forceFill({ inventory: { services: [], listeners: [], firewall: { backend: 'ufw', active: true } } }).save();
    for (const deploy of await moveJobs(to, 'deploy')) await finishMoveJob(deploy);
    for (const copy of await MachineMoveCopy.query().get()) {
        await finishMoveJob(await jobOf(copy.backup_job_id), 'succeeded', { snapshot: '1700-move1', location: `sftp://203.0.113.20/moves/${move.id}/${copy.container}/1700-move1` });
    }
    expect([...new Set(await MachineMoveCopy.query().pluck<string>('state'))]).toEqual(['sent']);

    travel(29).minutes();
    await to.forceFill({ last_seen_at: now() }).save();
    await tick();
    expect((await move.refresh()).state).toBe('copying');

    travel(2).minutes();
    await to.forceFill({ last_seen_at: now() }).save();
    await tick();
    expect((await move.refresh()).state).toBe('failed');
    expect(move.error).toContain('never showed up on new-box');
});

const revokesOf = async (to: Machine): Promise<DaemonJob[]> => (await moveJobs(to, 'backup_receiver')).filter((j) => jobIn(j).public_keys.length === 0);

test('a key the destination didn’t take off stays on record and is taken off again', async () => {
    const [, , to, , move] = await moveSwitched();
    expect(await revokesOf(to)).toHaveLength(1);

    await finishMoveJob((await revokesOf(to))[0], 'failed', {}, 'authorized_keys is read-only');
    expect((await move.refresh()).receiver_state).toBe('revoking');

    // The destination is offline: nothing is sent until it's back.
    await to.forceFill({ last_seen_at: now().subMinutes(10) }).save();
    await tick();
    expect(await revokesOf(to)).toHaveLength(1);
    expect((await move.refresh()).receiver_state).toBe('revoking');

    await to.forceFill({ last_seen_at: now() }).save();
    await tick();
    expect(await revokesOf(to)).toHaveLength(2);
    await finishMoveJob((await revokesOf(to))[1]);
    expect((await move.refresh()).receiver_state).toBe('revoked');

    await tick();
    expect(await revokesOf(to)).toHaveLength(2);
});

test('nothing deploys an app on the source while it switches over, and a deploy on its way holds the switch-over', async () => {
    const [workspace, from, to, url, move] = await moveToReady();
    const owner = await ownerOf(workspace);
    const queue = DaemonJobQueue.make();
    const spec = jobIn((await moveJobs(from, 'deploy'))[0]);
    const refused = 'shop is moving to new-box. Finish or roll back the move before deploying it on old-box.';

    // A deploy still on its way on the source, sent before the move started: the switch-over waits for it.
    const running = await DaemonJob.query().create({ id: Str.uuid(), machine_id: from.id, user_id: owner.id, kind: 'deploy', service: 'shop', state: 'running', command: { job: spec } });
    (await send(workspace, `${url}/moves/${move.id}/switch`)).assertConflict().assertJsonPath('error', 'shop is being deployed on old-box. Switch over once that has finished.');
    await running.forceFill({ state: 'succeeded', finished_at: now() }).save();

    (await send(workspace, `${url}/moves/${move.id}/switch`)).assertOk();
    // A push deploy held in the panel, waiting for the deploy before it.
    const held = await DaemonJob.query().create({ id: Str.uuid(), machine_id: from.id, user_id: owner.id, kind: 'deploy', service: 'shop', state: 'queued', held: true, command: { job: spec } });

    // A push, a deploy hook or a Docker Hub redeploy all queue a deploy: refused.
    await expect(queue.deploy(from, owner, spec)).rejects.toThrow(refused);
    // A deploy held from before is refused once it's let go.
    await queue.release(await held.refresh());
    expect((await held.refresh()).state).toBe('refused');
    expect((held.error as Bag).message).toBe(refused);
    // The destination and other apps aren't held.
    expect((await queue.deploy(to, owner, { ...spec, service: 'other' })).state).not.toBe('refused');
});

test('nothing deploys an app on the source while the move copies it, so the copies stay of the containers it runs', async () => {
    const [workspace, from, , url, move] = await moveToReady();
    const owner = await ownerOf(workspace);
    const queue = DaemonJobQueue.make();
    const spec = jobIn((await moveJobs(from, 'deploy'))[0]);

    await expect(queue.deploy(from, owner, spec)).rejects.toThrow('shop is being copied to new-box for a move. Cancel the move before deploying it on old-box.');

    (await send(workspace, `${url}/moves/${move.id}/cancel`)).assertOk();
    expect((await queue.deploy(from, owner, spec)).state).not.toBe('refused');
});

test('a switch-over refuses when a container it copies from was replaced since the move started', async () => {
    const [workspace, from, , url, move] = await moveToReady();
    // A rollback on the source (not a deploy, so nothing refused it) runs another release now.
    const inventory = structuredClone(from.inventory) as Bag;
    inventory.services[0].name = 'serveros-shop-cccccccccccc';
    await from.forceFill({ inventory }).save();

    (await send(workspace, `${url}/moves/${move.id}/switch`))
        .assertConflict()
        .assertJsonPath('error', 'serveros-shop-aaaaaaaaaaaa on old-box has changed since the move started, so its data can’t be copied from it. Cancel the move and start it again.');
    expect((await move.refresh()).state).toBe('ready');
    expect(await moveJobs(from, 'service_action')).toEqual([]);
});

test('a job reported twice moves a copy on once', async () => {
    fakeMoveKeys();
    const [workspace, from, to, url] = await moveSetup();
    (await send(workspace, `${url}/moves`, { to: to.id })).assertAccepted();
    const move = (await MachineMove.query().sole()) as MachineMove;
    await finishMoveJob((await moveJobs(to, 'backup_receiver'))[0], 'succeeded', { host_key: 'ssh-ed25519 AAAAhostkey' });
    await destinationRuns(to);
    await finishFirstDeploys(to);

    const sent = (await moveJobs(from, 'backup_to'))[0];
    const result = { snapshot: '1700-move1', bytes: 2048, location: `sftp://203.0.113.20/moves/${move.id}/serveros-shop-aaaaaaaaaaaa/1700-move1` };
    // The gateway and the tick both report it at once: while one has read
    // the copy as sending, the other applies the result and queues the restore.
    let other = false;
    listening = true;
    MachineMoveCopy.retrieved(async (copy: MachineMoveCopy) => {
        if (listening && !other && copy.state === 'sending' && copy.backup_job_id === sent.id) {
            other = true;
            await MachineMoves.make().jobFinished(await sent.refresh());
        }
    });
    await finishMoveJob(sent, 'succeeded', result);

    const copy = (await MachineMoveCopy.query().where('backup_job_id', sent.id).sole()) as MachineMoveCopy;
    expect(other).toBe(true);
    expect(copy.state).toBe('restoring');
    expect(await moveJobs(to, 'restore')).toHaveLength(1);

    // Reported again later, it changes nothing either.
    await MachineMoves.make().jobFinished(await sent.refresh());
    await tick();
    expect((await copy.refresh()).state).toBe('restoring');
    expect(await moveJobs(to, 'restore')).toHaveLength(1);

    // A deploy reported again doesn't deploy the app a second time either.
    await MachineMoves.make().jobFinished(await (await moveJobs(to, 'deploy'))[0].refresh());
    expect(await moveJobs(to, 'deploy')).toHaveLength(2);
});

test('an app in a project can’t move yet', async () => {
    const [workspace, from, to, url] = await moveSetup();
    const project = new Project({ name: 'Storefront' });
    await project.forceFill({ workspace_id: workspace.id }).save();
    await new ProjectNode({ machine_id: from.id, name: 'shop', kind: 'app' }).forceFill({ project_id: project.id }).save();

    const check = await moveCheck(workspace, url, to);
    expect(check.ready).toBe(false);
    expect(check.blocking).toContain('shop is in the project Storefront. Moves don’t take projects along yet, so its links and private network wouldn’t follow it.');
});

test('the destination gets the version the source runs, not a newer deploy it rolled back from', async () => {
    fakeMoveKeys();
    const [workspace, from, to, url] = await moveSetup();
    // Deployed b, then rolled back to a.
    await (
        await moveDeploy(from, 'shop', { repo: 'https://github.com/acme/shop', commit: 'b'.repeat(40), dockerfile: 'Dockerfile', domains: ['shop.example.com'], port: 3000 })
    )
        .forceFill({ created_at: now().addMinute() })
        .save();
    await (
        await DaemonJob.query().create({
            id: Str.uuid(), machine_id: from.id, user_id: workspace.owner_id, kind: 'rollback', service: 'shop', state: 'succeeded',
            result: { commit: 'a'.repeat(40) }, command: { job: { type: 'rollback', service: 'shop' } },
        })
    )
        .forceFill({ created_at: now().addMinutes(2) })
        .save();

    (await send(workspace, `${url}/moves`, { to: to.id })).assertAccepted();

    const shop = (await moveJobs(to, 'deploy')).find((j) => j.service === 'shop')!;
    expect(jobIn(shop).commit).toBe('a'.repeat(40));
});

test('the destination gets the image the source runs, not a newer one it rolled back from', async () => {
    fakeMoveKeys();
    const [workspace, from, to, url] = await moveSetup();
    const image = (tag: string, commit: string) => ({ repo: '', commit: commit.repeat(40), port: 80, files: [], build: { method: 'image', image: `ghcr.io/acme/app:${tag}` } });
    await moveFound(from, 'hub');
    await (await moveDeploy(from, 'hub', image('1.0', 'b'))).forceFill({ created_at: now().subMinutes(3) }).save();
    await (await moveDeploy(from, 'hub', { ...image('2.0', 'c'), env: { MODE: 'new' } })).forceFill({ created_at: now().subMinutes(2) }).save();
    await (
        await DaemonJob.query().create({
            id: Str.uuid(), machine_id: from.id, user_id: workspace.owner_id, kind: 'rollback', service: 'hub', state: 'succeeded',
            result: { commit: 'b'.repeat(40) }, command: { job: { type: 'rollback', service: 'hub' } },
        })
    )
        .forceFill({ created_at: now().subMinute() })
        .save();

    (await send(workspace, `${url}/moves`, { to: to.id })).assertAccepted();

    const hub = (await moveJobs(to, 'deploy')).find((j) => j.service === 'hub')!;
    expect(jobIn(hub)).toMatchObject({ commit: 'b'.repeat(40), build: { image: 'ghcr.io/acme/app:1.0' }, env: { MODE: 'new' } });
});

test('switching over stops every copy of a scaled app, so none writes during the final copy', async () => {
    const [workspace, from, , url, move] = await moveToReady(async (machine) => {
        await moveFound(machine, 'web-c2', { name: 'serveros-shop-aaaaaaaaaaaa-c2', status: 'running' });
        await moveFound(machine, 'other-c2', { name: 'serveros-other-aaaaaaaaaaaa-c2', status: 'running' });
    });

    (await send(workspace, `${url}/moves/${move.id}/switch`)).assertOk();

    expect((await actionJobs(from, 'stop')).map(serviceOf).sort()).toEqual(['docker:web', 'docker:web-c2']);
});

test('an earlier deploy can’t be retried on the source while its app is moving', async () => {
    const [workspace, from] = await moveToReady();
    const last = (await DaemonJob.query().where('machine_id', from.id).where('kind', 'deploy').where('service', 'shop').first()) as DaemonJob;

    await expect(DaemonJobQueue.make().retry(last, await ownerOf(workspace))).rejects.toThrow('shop is being copied to new-box for a move. Cancel the move before deploying it on old-box.');
});

test('a machine that left the workspace after the check isn’t moved to', async () => {
    const [workspace, from, to] = await moveSetup();
    const elsewhere = await WorkspaceFactory.new().create();
    await Machine.query().whereKey(to.id).update({ workspace_id: elsewhere.id });

    await expect(transaction(() => MachineMoves.lockPair(from, to))).rejects.toThrow('This move can’t start yet.');
    expect(from.workspace_id).toBe(workspace.id);
});

/** The workspace has a Cloudflare account connected, as far as the panel knows. */
async function moveCloudflare(workspace: Workspace): Promise<void> {
    await workspace.integrations().create({
        provider: 'cloudflare',
        label: 'Acme',
        credentials: { token: FakeCloudflare.TOKEN },
        fingerprint: Integration.fingerprintOf('cloudflare', { token: FakeCloudflare.TOKEN }),
        meta: { account: 'Acme', zones: 1 },
        status: Integration.CONNECTED,
        last_checked_at: now(),
    });
}

test('rolling back points Cloudflare records back at the source instead of deleting them', async () => {
    let cloudflare!: FakeCloudflare;
    const [workspace, from, to, url, move] = await moveSwitched(async (machine) => {
        cloudflare = FakeCloudflare.install(false);
        cloudflare.zone('example.com');
        await moveCloudflare(await workspaceOf(machine));
        await machine.forceFill({ ip_address: '203.0.113.10' }).save();
        await CloudflareDns.make().point(machine, 'shop', ['shop.example.com']);
    });

    // The switch-over pointed the record at the destination.
    expect(cloudflare.recordsNamed('shop.example.com').map((r) => r.content)).toEqual(['203.0.113.20']);

    (await send(workspace, `${url}/moves/${move.id}/rollback`)).assertOk();
    const redeploy = await jobOf(((await MachineMoveApp.query().where('name', 'shop').sole()) as MachineMoveApp).deploy_job_id);
    expect(jobIn(redeploy).domains).toEqual([]);

    // The destination finishes deploying without the domain, as the machine reports it.
    expect(redeploy.machine_id).toBe(to.id);
    await finishThroughGateway(redeploy);

    expect(cloudflare.recordsNamed('shop.example.com').map((r) => r.content)).toEqual(['203.0.113.10']);
    expect(((await IntegrationDnsRecord.query().sole()) as IntegrationDnsRecord).machine_id).toBe(from.id);
});

test('a move that breaks while following a job never stops what else follows that job', async () => {
    Exceptions.fake();
    Queue.fake([PointCloudflareDomains]);
    const [workspace, from] = await moveSetup();
    await moveCloudflare(workspace);
    app.instance(MachineMoves.phpClass, {
        jobFinished: async () => {
            throw new RuntimeException('A move bug.');
        },
    });
    const deploy = await moveDeploy(from, 'shop', { repo: 'https://github.com/acme/shop', commit: 'a'.repeat(40), domains: ['shop.example.com'] });
    await deploy.forceFill({ state: 'running' }).save();

    await finishThroughGateway(deploy);

    Exceptions.assertReported(RuntimeException, (e) => (e as Error).message === 'A move bug.');
    Queue.assertPushed(PointCloudflareDomains, (job: PointCloudflareDomains) => job.finishedJobId === deploy.id);
});

test('a machine a move is under way to or from can’t go to another workspace', async () => {
    const [workspace, from, to, url, move] = await moveToReady();
    const owner = await ownerOf(workspace);

    for (const machine of [from, to]) {
        (await actingAs(owner).post('/workspaces', { name: 'Client B', machines: [machine.id] })).assertSessionHasErrors({
            machines: `A move from old-box to new-box is under way. Finish, roll back or cancel it before moving ${machine.name} to another workspace.`,
        });
        expect((await machine.refresh()).workspace_id).toBe(workspace.id);
    }
    expect(await Workspace.query().where('name', 'Client B').exists()).toBe(false);

    (await send(workspace, `${url}/moves/${move.id}/cancel`)).assertOk();
    (await actingAs(owner).post('/workspaces', { name: 'Client B', machines: [from.id] })).assertSessionHasNoErrors();
    expect((await from.refresh()).workspace_id).toBe(((await Workspace.query().where('name', 'Client B').sole()) as Workspace).id);
});

test('rolling back during the switch-over starts an app only once its stop has finished', async () => {
    const [workspace, from, , url, move] = await moveToReady();
    (await send(workspace, `${url}/moves/${move.id}/switch`)).assertOk();
    const stop = (await moveJobs(from, 'service_action'))[0];
    expect(jobIn(stop)).toMatchObject({ action: 'stop', service: 'docker:web' });
    expect(stop.state).toBe('queued');

    (await send(workspace, `${url}/moves/${move.id}/rollback`)).assertOk().assertJsonPath('state', 'rolling_back');
    await tick();
    expect(await actionJobs(from, 'start')).toEqual([]);
    expect((await move.refresh()).state).toBe('rolling_back');

    // The machine finishes the stop, then gets the start.
    await finishMoveJob(stop);
    const starts = await actionJobs(from, 'start');
    expect(starts.map(serviceOf)).toEqual(['docker:web']);
    await finishMoveJob(starts[0]);
    await stopDestinationCopies(move);
    expect((await move.refresh()).state).toBe('rolled_back');
});

test('with Cloudflare connected, a tunnel’s records stay on the tunnel through the switch-over and a rollback', async () => {
    let cloudflare!: FakeCloudflare;
    const [workspace, from, to, url, move] = await moveToReady(async (machine) => {
        cloudflare = FakeCloudflare.install(false);
        cloudflare.zone('example.com');
        await moveCloudflare(await workspaceOf(machine));
        await withMoveTunnel(machine);
        await CloudflareDns.make().point(machine, 'shop', ['shop.example.com']);
    });
    const onTunnel = () => {
        const records = cloudflare.recordsNamed('shop.example.com');
        expect(records).toHaveLength(1);
        expect(records[0]).toMatchObject({ type: 'CNAME', content: `${MOVE_TUNNEL_ID}.cfargotunnel.com`, proxied: true });
    };
    onTunnel();

    (await send(workspace, `${url}/moves/${move.id}/switch`, { tunnel_token: moveTunnelToken() })).assertOk();
    for (const machine of [from, to]) {
        for (const stop of await moveJobs(machine, 'service_action')) await finishThroughGateway(stop);
    }
    await copyEverything(move);
    // The destination deploys with the domains before the tunnel has moved to it.
    await finishDeploys('deploying_domains', finishThroughGateway);
    onTunnel();
    await finishThroughGateway((await moveJobs(to, 'tunnel'))[0], 'succeeded', { tunnel: { state: 'connected', tunnel_id: MOVE_TUNNEL_ID, plain_http: true } });
    await finishThroughGateway(last(await moveJobs(from, 'tunnel')));
    expect((await move.refresh()).state).toBe('switched');
    expect((await from.refresh()).tunnel).toBeNull();
    onTunnel();

    // Rolling back: the destination lets go of the domains before the tunnel is back on the source.
    (await send(workspace, `${url}/moves/${move.id}/rollback`)).assertOk();
    await finishDeploys('removing_domains', finishThroughGateway);
    onTunnel();
    expect(((await IntegrationDnsRecord.query().sole()) as IntegrationDnsRecord).machine_id).toBe(from.id);
});

/** Scaling is on for the machine's daemon, and the shop app scales itself on it. */
async function moveAutoscaled(machine: Machine): Promise<void> {
    config({ 'daemon.scaling_since': '0.1.1-pre.54' });
    const settings = structuredClone(machine.app_settings ?? {}) as Bag;
    settings.shop = { ...settings.shop, scaling: { mode: 'auto', min: 1, max: 4, cpu_target: 60, user_id: (await workspaceOf(machine)).owner_id } };
    await machine.forceFill({ app_settings: settings }).save();
}

/** The machine reports the app's container stopped. */
async function moveContainerStopped(machine: Machine, key: string): Promise<void> {
    const inventory = structuredClone(machine.inventory) as Bag;
    for (const service of inventory.services) if (service.key === key) service.status = 'exited';
    inventory.complete = true;
    await machine.forceFill({ inventory, inventory_scanned_at: now(), last_seen_at: now() }).save();
}

test('the autoscaler and scaling leave an app alone on both machines while a move switches it over, and the source stays stopped after', async () => {
    const [workspace, from, to, url, move] = await moveToReady(moveAutoscaled);
    (await send(workspace, `${url}/moves/${move.id}/switch`)).assertOk();
    await finishMoveJob((await moveJobs(from, 'service_action'))[0]);
    // Long enough after the last change that a copy gone from the list has stopped.
    travel(3).minutes();
    await moveContainerStopped(from, 'docker:web');

    const decision = (await Autoscaler.make().decide(await fresh(from), 'shop'))!;
    expect(decision.action).toBe('hold');
    expect(decision.reason.english()).toBe('Holding steady: a move is taking the app to another machine.');
    await Autoscaler.make().run();
    expect(await DaemonJob.query().where('kind', 'scale').exists()).toBe(false);

    // Nor by hand, on either machine.
    for (const machine of [from, to]) {
        await expect(DaemonJobQueue.make().queue(await fresh(machine), await ownerOf(workspace), 'scale', { type: 'scale', service: 'shop', replicas: 2 }, 'shop')).rejects.toThrow(
            'shop is moving from old-box to new-box. Its copies can change once the move is finished or rolled back.',
        );
    }

    // Once the move is over, the source's app stays stopped, as if stopped by hand.
    await finishStops(to);
    await copyEverything(move);
    await finishDeploys('deploying_domains');
    (await send(workspace, `${url}/moves/${move.id}/finish`)).assertOk();
    expect((await Autoscaler.make().decide(await fresh(from), 'shop'))!.reason.english()).toBe('Holding steady: the app was stopped. Start it again to scale it.');
    expect(await shopSettings(to)).not.toHaveProperty('stopped');
});

test('a rolled back app is the source’s to scale again', async () => {
    const [workspace, from, to, url, move] = await moveSwitched(moveAutoscaled);
    expect(await AppScaling.stoppedByHand(await fresh(from), 'shop')).toBe(true);

    (await send(workspace, `${url}/moves/${move.id}/rollback`)).assertOk();
    await finishDeploys('removing_domains');
    expect(await AppScaling.stoppedByHand(await fresh(from), 'shop')).toBe(true);
    for (const start of await actionJobs(from, 'start')) await finishMoveJob(start);
    await stopDestinationCopies(move);
    expect((await move.refresh()).state).toBe('rolled_back');
    expect(await AppScaling.stoppedByHand(await fresh(from), 'shop')).toBe(false);
    // The copy left on the destination, which took the app's scaling at the switch-over, stays stopped.
    expect(await AppScaling.stoppedByHand(await fresh(to), 'shop')).toBe(true);
});

test('the final copy restores the databases with nothing else of the moved apps running on the destination, then the files, then deploys them again', async () => {
    const [workspace, from, to, url, move] = await moveToReady();
    const roundOne = (await moveJobs(to, 'restore')).length;
    (await send(workspace, `${url}/moves/${move.id}/switch`)).assertOk();

    // The shop app on the destination uses the database: it stops. The database keeps running to be restored into.
    const quiet = await moveJobs(to, 'service_action');
    expect(quiet.map((j) => [serviceOf(j), jobIn(j).action])).toEqual([['docker:web2', 'stop']]);
    expect((await move.refresh()).destination_stopped).toEqual([{ key: 'docker:web2', job: quiet[0].id }]);

    // Nothing is copied until it has stopped.
    await finishStops(from);
    expect(await moveJobs(from, 'backup_to')).toHaveLength(2);
    await finishMoveJob(quiet[0]);
    for (const copy of await MachineMoveCopy.query().where('state', 'sending').get()) {
        await finishMoveJob(await jobOf(copy.backup_job_id), 'succeeded', {
            snapshot: '1700-move2', bytes: 2048, location: `sftp://203.0.113.20/moves/${move.id}/${copy.container}/1700-move2`,
        });
    }

    // The database first; the files, whose restore starts their container again, and the deploys only after.
    const restores = async () => (await moveJobs(to, 'restore')).slice(roundOne);
    expect((await restores()).map(serviceOf)).toEqual(['docker:pg2']);
    expect((await moveJobs(to, 'deploy')).filter((j) => (jobIn(j).domains ?? []).length > 0)).toEqual([]);
    await finishMoveJob((await restores())[0]);
    expect((await restores()).map(serviceOf)).toEqual(['docker:pg2', 'docker:web2']);
    await finishMoveJob((await restores())[1]);

    // The deploys with the domains start the apps again.
    expect(await appStates(move)).toEqual(['deploying_domains', 'deploying_domains']);
});

test('a destination stop that didn’t go through fails the switch-over, and is sent again on a retry', async () => {
    const [workspace, from, to, url, move] = await moveToReady();
    refuseJobs((job) => job.action === 'stop' && job.service === 'docker:web2');
    (await send(workspace, `${url}/moves/${move.id}/switch`)).assertOk();
    await finishStops(from);

    expect((await move.refresh()).toArray()).toMatchObject({
        state: 'failed',
        error: 'Some of the apps on new-box couldn’t be stopped before the final copy restores their databases. Try again, or roll back.',
    });
    expect(await moveJobs(from, 'backup_to')).toHaveLength(2);

    refuseJobs(() => false);
    (await send(workspace, `${url}/moves/${move.id}/retry`)).assertOk().assertJsonPath('state', 'switching');
    const stops = await moveJobs(to, 'service_action');
    expect(stops).toHaveLength(2);
    expect(jobIn(stops[1])).toMatchObject({ service: 'docker:web2', action: 'stop' });
    await finishMoveJob(stops[1]);
    expect(await moveJobs(from, 'backup_to')).toHaveLength(4);
});

test('a key the destination keeps turning down is tried less often each time, and the move says so', async () => {
    const [, , to, , move] = await moveSwitched();
    const seenAndTick = async () => {
        await to.forceFill({ last_seen_at: now() }).save();
        await tick();
    };
    const fail = async (index: number) => finishMoveJob((await revokesOf(to))[index], 'failed', {}, 'authorized_keys is read-only');
    const left = 'new-box hasn’t taken this move’s key off its backup receiver yet. ServerOS keeps trying, less often each time. Check new-box’s daemon is running and up to date.';

    // The first is tried again on the next minute, then 2, then 4 minutes after each.
    await fail(0);
    await seenAndTick();
    expect(await revokesOf(to)).toHaveLength(2);
    await fail(1);
    await seenAndTick();
    expect(await revokesOf(to)).toHaveLength(2);
    travel(2).minutes();
    await seenAndTick();
    expect(await revokesOf(to)).toHaveLength(3);
    expect((await move.refresh()).error).toBeNull();
    await fail(2);
    for (let minute = 0; minute < 3; minute++) {
        travel(1).minutes();
        await seenAndTick();
    }
    expect(await revokesOf(to)).toHaveLength(3);
    travel(1).minutes();
    await seenAndTick();
    expect(await revokesOf(to)).toHaveLength(4);
    expect((await move.refresh()).error).toBe(left);
    expect((await shown(move)).error).toBe(left);

    // Once it's gone, the move stops saying so.
    await finishMoveJob((await revokesOf(to))[3]);
    expect((await move.refresh()).toArray()).toMatchObject({ receiver_state: 'revoked', error: null });
});

/** The machine's jobs of the kind that are still on their way. */
const queuedMoveJobs = async (machine: Machine, kind: string): Promise<DaemonJob[]> => (await moveJobs(machine, kind)).filter((j) => j.state === 'queued');

test('rolling back stops the copies on the destination once they’ve let go of the domains, keeps them, and closes the ports the move opened', async () => {
    const [workspace, from, to, url, move] = await moveToReady((machine) => pastJob(machine, 'firewall_rule', { type: 'firewall_rule', action: 'open', rule: '8080/tcp' }, 30));
    await finishMoveJob((await queuedMoveJobs(to, 'firewall_rule'))[0]);
    (await send(workspace, `${url}/moves/${move.id}/switch`)).assertOk();
    await finishStops(from, to);
    await copyEverything(move);
    await finishDeploys('deploying_domains');
    expect((await move.refresh()).state).toBe('switched');
    const before = (await moveJobs(to, 'service_action')).length;

    (await send(workspace, `${url}/moves/${move.id}/rollback`)).assertOk();
    const close = await queuedMoveJobs(to, 'firewall_rule');
    expect(close.map(jobIn)).toEqual([{ type: 'firewall_rule', action: 'close', rule: '8080/tcp' }]);
    await finishMoveJob(close[0]);
    await finishStops(from);
    for (const start of await queuedMoveJobs(from, 'service_action')) await finishMoveJob(start);
    await finishDeploys('removing_domains');

    // Not until the destination has said what runs there since it let go of the domains.
    expect(await moveJobs(to, 'service_action')).toHaveLength(before);
    expect((await move.refresh()).state).toBe('rolling_back');
    await to.forceFill({ inventory_scanned_at: now().addSecond() }).save();
    await tick();
    const stops = (await moveJobs(to, 'service_action')).slice(before);
    expect(stops.map((j) => [serviceOf(j), jobIn(j).action])).toEqual([['docker:web2', 'stop'], ['docker:pg2', 'stop']]);
    expect((await move.refresh()).state).toBe('rolling_back');

    for (const stop of stops) await finishMoveJob(stop);
    expect((await move.refresh()).toArray()).toMatchObject({ state: 'rolled_back', error: null });
    expect((await shown(move)).firewall).toEqual([{ rule: '8080/tcp', state: 'closed', error: null }]);
    expect(await moveJobs(to, 'service_remove')).toEqual([]);
});

test('cancelling closes the ports the move opened on the destination, and leaves ones that were open there already', async () => {
    const [workspace, , to, url, move] = await moveToReady(async (from, destination) => {
        await pastJob(from, 'firewall_rule', { type: 'firewall_rule', action: 'open', rule: '8080/tcp' }, 30);
        await pastJob(from, 'firewall_rule', { type: 'firewall_rule', action: 'open', rule: '9000/tcp' }, 25);
        await pastJob(destination, 'firewall_rule', { type: 'firewall_rule', action: 'open', rule: '9000/tcp' }, 20);
    });
    const opening = await queuedMoveJobs(to, 'firewall_rule');
    expect(opening.map((j) => jobIn(j).rule)).toEqual(['8080/tcp']);
    await finishMoveJob(opening[0]);
    expect((await move.refresh()).state).toBe('ready');

    (await send(workspace, `${url}/moves/${move.id}/cancel`)).assertOk();
    const closing = await queuedMoveJobs(to, 'firewall_rule');
    expect(closing.map(jobIn)).toEqual([{ type: 'firewall_rule', action: 'close', rule: '8080/tcp' }]);
    await finishMoveJob(closing[0]);

    expect((await shown(await move.refresh())).firewall).toEqual([
        { rule: '8080/tcp', state: 'closed', error: null },
        { rule: '9000/tcp', state: 'opened', error: null },
    ]);
    expect(await queuedMoveJobs(to, 'firewall_rule')).toEqual([]);
});
