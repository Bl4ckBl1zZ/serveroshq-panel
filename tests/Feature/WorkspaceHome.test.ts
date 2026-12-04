/** tests/Feature/WorkspaceHomeTest.php */
import { expect, test } from 'vitest';
import { now } from '@/server/laravel/clock';
import { Str } from '@/server/laravel/str';
import { AgentFix } from '@/server/models/AgentFix';
import { Backup } from '@/server/models/Backup';
import { BackupDestination } from '@/server/models/BackupDestination';
import type { Machine } from '@/server/models/Machine';
import { MachinePackageUpdate } from '@/server/models/MachinePackageUpdate';
import { MachineVulnerability } from '@/server/models/MachineVulnerability';
import type { User } from '@/server/models/User';
import { Vulnerability } from '@/server/models/Vulnerability';
import type { Workspace } from '@/server/models/Workspace';
import { extensions } from '@/server/support/Extensions/Extensions';
import { UpgradeLink } from '@/server/support/Extensions/UpgradeLink';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, freezeTime, postJson, route } from '@tests/harness';

function homeUrl(workspace: Workspace): string {
    return `${workspace.url()}/`;
}

async function homeDestination(workspace: Workspace, name: string, endpoint: string): Promise<BackupDestination> {
    const destination = new BackupDestination().fill({
        name,
        type: 's3',
        settings: { endpoint, region: 'auto', bucket: 'b', access_key: 'k', secret_key: 's', path_style: true, prefix: '' },
    });
    destination.workspace_id = workspace.id;
    await destination.save();

    return destination;
}

const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;

test('a new workspace gets the empty home, with the setup steps left to the setup guide', async () => {
    const workspace = await WorkspaceFactory.new().create();
    extensions().setUpgradeLink(new UpgradeLink('Billing', 'workspace.settings.general'));

    (await actingAs(await ownerOf(workspace)).get(homeUrl(workspace)))
        .assertOk()
        .assertInertia((page) => page
            .component('workspace/Home')
            .where('workspace.host', workspace.host())
            .where('overview.machines', 0)
            .where('overview.averageCpu', null)
            .where('busiest', [])
            .where('security.package', null)
            .where('backups.covered', 0)
            .missing('onboarding')
            .missing('onboardingDismissed')
            .where('setupGuide.percent', 0)
            .has('issues', 0));
});

test('the overview counts machines online, services running, monitor uptime and the CPU of those reporting', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const service = (key: string, status: string) => ({ key, name: key, kind: 'app', manager: 'docker', status, ports: [] });
    const machine = await MachineFactory.new().for(workspace).create({ cpu_percent: 30, services_count: 3 });
    await machine.forceFill({ inventory: { scanned_at: 1, complete: true, services: [service('docker:a', 'running'), service('docker:b', 'stopped'), service('docker:c', 'running')], listeners: [] } }).save();
    await MachineFactory.new().for(workspace).create({ cpu_percent: null, services_count: 0 });
    await (await MachineFactory.new().for(workspace).create({ name: 'search-1', cpu_percent: 99, services_count: 1 }))
        .forceFill({ uid: Str.uuid(), last_seen_at: now().subMinutes(12) })
        .save();
    await MachineFactory.new().create({ cpu_percent: 99 });
    const monitor = async (name: string, status: string, paused: boolean, daily: Record<string, number[]>) =>
        (await workspace.monitors().create({ name, type: 'http', url: `https://${name}.example.com/`, status, paused, interval_seconds: 60, timeout_seconds: 10 }))
            .forceFill({ daily })
            .save();
    await monitor('shop', 'up', false, { [now().toDateString()]: [1000, 999, 0], [now().subDays(40).toDateString()]: [100, 0, 0] });
    await monitor('api', 'down', false, { [now().toDateString()]: [1000, 997, 0] });
    await monitor('old', 'up', true, { [now().toDateString()]: [1000, 0, 0] });

    (await actingAs(await ownerOf(workspace)).get(homeUrl(workspace))).assertInertia((page) => page
        .where('overview', {
            machines: 3,
            online: 2,
            offline: ['search-1'],
            connecting: 0,
            services: 4,
            running: 2,
            serviceProblems: 0,
            monitors: 3,
            monitorsDown: 1,
            uptime: 99.8,
            averageCpu: 30,
            reporting: 1,
        }));
});

test('the busiest five machines by CPU are shown, leaving out machines that went quiet', async () => {
    const workspace = await WorkspaceFactory.new().create();
    for (const [name, cpu] of Object.entries({ a: 10, b: 86, c: 71, d: 34, e: 22, f: 18 })) {
        await MachineFactory.new().for(workspace).create({ name, cpu_percent: cpu });
    }
    await (await MachineFactory.new().for(workspace).create({ name: 'quiet', cpu_percent: 95 }))
        .forceFill({ uid: Str.uuid(), last_seen_at: now().subHour() })
        .save();
    await MachineFactory.new().for(workspace).create({ name: 'new', cpu_percent: null });

    (await actingAs(await ownerOf(workspace)).get(homeUrl(workspace))).assertInertia((page) => page
        .where('busiest', (busiest: { name: string; cpu: number }[]) =>
            JSON.stringify(busiest.map((m) => [m.name, m.cpu])) === JSON.stringify([['b', 86], ['c', 71], ['d', 34], ['e', 22], ['f', 18]])));
});

test('what needs a look is listed worst first, each with a short line about it', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const connected = async (attrs: Record<string, unknown>) => {
        const machine = await MachineFactory.new().for(workspace).create({ environment: 'production', last_backup_at: now() });
        await machine.forceFill({ uid: Str.uuid(), last_seen_at: now(), ...attrs }).save();
        return machine;
    };
    await connected({ name: 'healthy', disks: [{ mount: '/', used: 10 * 2 ** 30, total: 80 * 2 ** 30 }], disk_percent: 12 });
    await connected({ name: 'gone', last_seen_at: now().subMinutes(10) });
    await connected({ name: 'full', disks: [{ mount: '/', used: 76 * 2 ** 30, total: 80 * 2 ** 30 }], disk_percent: 95 });
    await connected({ name: 'filling', disks: [{ mount: '/var/lib/docker', used: 70 * 2 ** 30, total: 80 * 2 ** 30 }], disk_percent: 87, backup_schedule: 'daily', last_backup_at: now().subDays(3) });
    await connected({ name: 'tight', memory_used_mb: 3994, facts: { memory_bytes: 4 * 2 ** 30 } });
    await workspace.monitors().create({
        name: 'Shop', type: 'http', url: 'https://shop.example.com/', status: 'down', last_error: 'Returned 502.', interval_seconds: 60, timeout_seconds: 10,
        status_changed_at: now().subMinutes(4), ssl_expires_at: now().addDays(5),
    });
    const monitor = await workspace.monitors().value<number>('id');

    const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
    (await actingAs(await ownerOf(workspace)).get(homeUrl(workspace)))
        .assertInertia((page) => page
            .where('issues', (issues: { title: string }[]) => same(issues.map((issue) => issue.title), [
                'Shop is down',
                'gone stopped reporting',
                'full is 95% full',
                'filling is 87% full',
                'tight is using 97% of its memory',
                'Shop’s certificate expires in 4 days',
                'filling hasn’t been backed up since 3 days ago',
            ]))
            .where('issues', (issues: { brief: string }[]) => same(issues.map((issue) => issue.brief), [
                'Returned 502. Down for 4 minutes.',
                'Its daemon stopped answering 10 minutes ago.',
                'Its main disk has 4 GB left.',
                'The disk at /var/lib/docker has 10 GB left.',
                '3.9 GB of 4 GB in use.',
                `It expires on ${now().addDays(5).format('j M')}.`,
                'It’s set to back up daily, but no backup has finished.',
            ]))
            .where('issues.2.detail', (d: string) => d.includes('Its main disk has 4 GB left'))
            .where('issues.0.href', workspace.url(`/monitors/${monitor}`))
            .where('issues.0.dismissible', true)
            .where('overview.offline', ['gone']));
});

test('the worst vulnerable package is drawn with the machines it is on, and asks for a look when it is serious', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const made: Machine[] = [];
    for (const name of ['web-1', 'api-1', 'db-1', 'worker-1']) made.push(await MachineFactory.new().for(workspace).create({ name }));
    const [web, api, db, worker] = made;
    const critical = await Vulnerability.query().create({ cve: 'CVE-2026-1', severity: 'critical', exploited: true });
    const critical2 = await Vulnerability.query().create({ cve: 'CVE-2026-2', severity: 'critical' });
    const high = await Vulnerability.query().create({ cve: 'CVE-2026-3', severity: 'high' });
    const find = (machine: Machine, v: Vulnerability, source: string) =>
        MachineVulnerability.query().create({ machine_id: machine.id, vulnerability_id: v.id, source, packages: [source], detected_at: now() });
    for (const machine of [web, api, db, worker]) {
        await find(machine, critical, 'openssl');
        await find(machine, critical2, 'openssl');
    }
    await find(web, high, 'sudo');
    await MachineVulnerability.query().create({ machine_id: api.id, vulnerability_id: high.id, source: 'linux', packages: ['linux'], detected_at: now(), resolved_at: now() });
    for (const machine of [web, api, db]) {
        await MachinePackageUpdate.query().create({ machine_id: machine.id, name: 'openssl', installed: '3.0.1', candidate: '3.0.2', security: true });
    }
    await MachinePackageUpdate.query().create({ machine_id: web.id, name: 'vim', installed: '9.0', candidate: '9.1', security: false });

    (await actingAs(await ownerOf(workspace)).get(homeUrl(workspace))).assertInertia((page) => page
        .where('security.package', 'openssl')
        .where('security.severity', 'critical')
        .where('security.cves', 2)
        .where('security.exploited', 1)
        .where('security.machines', [{ id: web.id, name: 'web-1' }, { id: api.id, name: 'api-1' }, { id: db.id, name: 'db-1' }])
        .where('security.affected', 4)
        .where('security.critical', 2)
        .where('security.high', 1)
        .where('security.updates', 3)
        .where('issues.0.title', '2 critical CVEs in openssl')
        .where('issues.0.brief', 'One is being exploited. 3 security updates are waiting.')
        .where('issues.0.href', route('workspace.updates.index', { workspace: workspace.slug }))
        .where('issues.0.dismissible', false));
});

test('with no known vulnerabilities the security card follows the update waiting on the most machines, without asking for a look', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const [a, b] = await MachineFactory.new().for(workspace).count(2).create();
    for (const [machine, name] of [[a, 'curl'], [b, 'curl'], [a, 'zlib']] as const) {
        await MachinePackageUpdate.query().create({ machine_id: machine.id, name, installed: '1', candidate: '2', security: true });
    }

    (await actingAs(await ownerOf(workspace)).get(homeUrl(workspace))).assertInertia((page) => page
        .where('security.package', 'curl')
        .where('security.severity', null)
        .where('security.cves', 0)
        .where('security.affected', 2)
        .where('security.updates', 3)
        .has('issues', 0));
});

test('the backups card counts what is covered, puts failures first and names where backups go', async () => {
    freezeTime();
    const workspace = await WorkspaceFactory.new().create();
    const r2 = await homeDestination(workspace, 'R2', 'https://acc123.r2.cloudflarestorage.com');
    const b2 = await homeDestination(workspace, 'B2', 's3.eu-central-003.backblazeb2.com');
    const machine = async (name: string, to: BackupDestination | null, schedule = 'daily') => {
        const m = await MachineFactory.new().for(workspace).create({ name });
        await m.forceFill({ backup_destination_id: to?.id ?? null, backup_schedule: schedule }).save();
        return m;
    };
    const api = await machine('api-1', r2);
    const db = await machine('db-1', r2);
    await machine('web-1', b2, 'weekly');
    await machine('staging-1', null, 'off');
    const backup = async (m: Machine, state: string, trigger: string, at: ReturnType<typeof now>) => {
        const b = new Backup().fill({ service: 'docker:a', service_name: 'a', trigger, state });
        b.machine_id = m.id;
        b.created_at = at;
        await b.save();
        return b;
    };
    await backup(db, 'failed', 'scheduled', now().subHours(5));
    await backup(api, 'succeeded', 'scheduled', now().subHours(6));
    await backup(api, 'succeeded', 'pre-deploy', now().subHour());
    await backup(db, 'succeeded', 'manual', now().subHours(2));
    await backup(db, 'failed', 'scheduled', now().subHours(4));

    (await actingAs(await ownerOf(workspace)).get(homeUrl(workspace))).assertInertia((page) => page
        .where('backups.machines', 4)
        .where('backups.covered', 3)
        .where('backups.failed', 1)
        .where('backups.schedule', 'daily')
        .where('backups.lastRunAt', now().subHours(4).toIso8601String())
        .where('backups.sources', [
            { id: db.id, name: 'db-1', database: false, failed: true },
            { id: api.id, name: 'api-1', database: false, failed: false },
        ])
        .where('backups.destinations', [
            { id: r2.id, name: 'R2', logo: 'cloudflarestorage.com' },
            { id: b2.id, name: 'B2', logo: 'backblazeb2.com' },
        ]));
});

test('fixes waiting for approval ask for a look', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create();
    const fix = await AgentFix.query().create({ workspace_id: workspace.id, machine_id: machine.id, state: 'needs_approval', title: 'nginx is stale' });

    (await actingAs(await ownerOf(workspace)).get(homeUrl(workspace))).assertInertia((page) => page
        .where('issues.0.title', 'A fix needs your approval')
        .where('issues.0.brief', 'nginx is stale')
        .where('issues.0.action', 'Review')
        .where('issues.0.href', route('workspace.fixes.index', { workspace: workspace.slug, fix: fix.id }))
        .where('issues.0.dismissible', false));
});

test('telemetry keeps real disks and how full the fullest one is', async () => {
    config({ 'daemon.gateway_secret': 'test-gateway-secret' });
    const machine = await MachineFactory.new().create();
    await machine.forceFill({ uid: Str.uuid() }).save();
    const disk = (mount: string, used: number, free: number) => ({ mount, used_bytes: used, free_bytes: free, inodes_used: 0, inodes_free: 0, read_bytes: 0, write_bytes: 0 });

    (await postJson(`/api/gateway/machines/${machine.uid}/ingest`, { envelopes: [{ v: 1, kind: 'telemetry', payload: { samples: [{
        ts: now().getTimestamp(), cpu_percent: 5, mem_used: 2 ** 30,
        disks: [disk('/', 30 * 2 ** 30, 50 * 2 ** 30), disk('/data', 90 * 2 ** 30, 10 * 2 ** 30), disk('/snap/core/1', 2 ** 30, 0), disk('/boot', 100 * 2 ** 20, 400 * 2 ** 20)],
    }] } }] }, { 'X-Gateway-Secret': 'test-gateway-secret' })).assertOk();

    const fresh = (await machine.refresh()) ?? machine;
    expect(fresh.disk_percent).toBe(90);
    expect((fresh.disks as { mount: string }[]).map((d) => d.mount)).toEqual(['/data', '/']);
});

test('the setup guide can be skipped and resumed per person', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const teammate = await UserFactory.new().create();
    await workspace.members().attach(teammate.id, { role: 'admin' });
    const owner = await ownerOf(workspace);

    (await actingAs(owner).post(`${homeUrl(workspace)}onboarding/dismiss`)).assertRedirect();

    (await actingAs(owner).get(`${homeUrl(workspace)}setup`)).assertInertia((page) => page.where('hidden', true).where('setupGuide', null));

    (await actingAs(teammate).get(`${homeUrl(workspace)}setup`)).assertInertia((page) => page.where('hidden', false));

    await actingAs(owner).delete(`${homeUrl(workspace)}onboarding/dismiss`);

    (await actingAs(owner).get(`${homeUrl(workspace)}setup`)).assertInertia((page) => page.where('hidden', false));
});

test('outsiders cannot skip a workspace setup guide', async () => {
    const workspace = await WorkspaceFactory.new().create();

    (await actingAs(await UserFactory.new().create()).post(`${homeUrl(workspace)}onboarding/dismiss`)).assertForbidden();
});
