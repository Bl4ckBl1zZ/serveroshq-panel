/**
 * The machine page's props checked against PHP: the seed mirrors
 * port/oracle/probes/MachineShowProbeTest.php, whose output is
 * tests/fixtures/machines/machine_show*.json (firewall, issues, scheduled tasks,
 * file places, jobs and their explanations, overview, live readings, the partial
 * reload of the optional `history`, and one job's JSON).
 */
import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { now } from '@/server/laravel/clock';
import { Backup } from '@/server/models/Backup';
import { BackupDestination } from '@/server/models/BackupDestination';
import { DaemonJob } from '@/server/models/DaemonJob';
import { Machine } from '@/server/models/Machine';
import { MachinePackageUpdate } from '@/server/models/MachinePackageUpdate';
import { MachineSample } from '@/server/models/MachineSample';
import { MaintenanceWindow } from '@/server/models/MaintenanceWindow';
import type { Project } from '@/server/models/Project';
import { ProjectNode } from '@/server/models/ProjectNode';
import { ServiceGroup } from '@/server/models/ServiceGroup';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { WorkspaceFactory } from '@tests/factories';
import { actingAs, travelTo } from '@tests/harness';

const fixture = (name: string) => JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '../../fixtures/machines', name), 'utf8')) as Record<string, unknown>;

/** What the controller sends (the rest are HandleInertiaRequests' shared props). */
const PAGE_PROPS = [
    'workspace', 'machine', 'recent', 'day', 'live', 'traffic', 'overview', 'range', 'scheduled', 'issues', 'defaultTab', 'access',
    'cloudServer', 'dockerCleanup', 'tailnet', 'importPlatform', 'serviceGroups', 'deployEnabled', 'deployWorkflows', 'jobs', 'files', 'consoleLock',
];

const pick = (props: Record<string, unknown>, keys: string[]) => Object.fromEntries(keys.filter((key) => key in props).map((key) => [key, props[key]]));

async function seed(): Promise<Workspace> {
    const workspace = await WorkspaceFactory.new().create({ name: 'Acme', slug: 'acme' });
    await (await workspace.related<User>('owner')).forceFill({ name: 'Olive Owner', email: 'olive@acme.dev' }).save();
    const destination = await BackupDestination.query().forceCreate({ workspace_id: workspace.id, name: 'Storage Box', type: 's3', status: 'ok' });
    const machine = await Machine.query().forceCreate({
        id: 201, workspace_id: workspace.id, name: 'web-1', ip_address: '203.0.113.20', provider: 'Hetzner',
        environment: 'production', services_count: 4, memory_used_mb: 7900, cpu_percent: 41, last_backup_at: now().subDays(3),
        uid: 'uid-201', last_seen_at: now().subSeconds(20), daemon_version: '0.1.0',
        telemetry_ts: now().subSeconds(25).getTimestamp(), load_1: 0.5, load_5: 0.75, load_15: 1.25, processes: 210,
        net_rx_rate: 1200, net_tx_rate: 3400, disk_percent: 91,
        updates_count: 2, security_updates_count: 1, updates_checked_at: now().subHours(2), reboot_required: true,
        backup_schedule: 'daily', backup_destination_id: destination.id,
        service_labels: { 'app:shop': 'Shop' },
        service_stats: { 'docker:aaa': { cpu: 3.5, memUsed: 1000, pids: 12, netRx: 10, netTx: 20 } },
        alert_state: { services: { looping: { 'docker:aaa': 1764700000 }, down: { 'systemd:nginx.service': 1764750000 } } },
        disks: [{ mount: '/', used: 91000000000, total: 100000000000 }],
        facts: {
            hostname: 'web-1', memory_bytes: 8589934592, docker_version: '27.0.1',
            interfaces: [{ name: 'docker0', addresses: ['172.17.0.1/16'] }, { name: 'eth0', addresses: ['203.0.113.20/24'] }],
            disks: [{ mount: '/', device: '/dev/sda1', fs_type: 'ext4', total_bytes: 100000000000 }],
            security: {
                ssh: { ports: [2222], permit_root_login: 'no', password_authentication: false, kbd_interactive_authentication: true, use_pam: true },
                logins: { window_secs: 7200, failed: 5, sources: 2, root: 1, accepted_password: 0 },
            },
        },
        inventory: {
            scanned_at: 1764700000, complete: true,
            services: [
                { key: 'systemd:nginx.service', name: 'nginx', kind: 'proxy', manager: 'systemd', status: 'running', ports: [80, 443], confidence: 95, details: { managed: 'true' }, working_dir: '/etc/nginx' },
                { key: 'docker:aaa', name: '/serveros-shop-abcdef123456', kind: 'app', manager: 'docker', status: 'running', ports: [3000], confidence: 99, details: { managed: 'true' } },
                { key: 'docker:bbb', name: 'serveros-pg-postgres-1', kind: 'database', manager: 'docker', status: 'running', ports: [5432], confidence: 95,
                    working_dir: '/var/lib/serveros/jobs/pg', origin: 'created',
                    details: { managed: 'true', image: 'postgres:17', mounts: '/srv/pg/data:/var/lib/postgresql/data, /etc/ssl:/certs' } },
                { key: 'docker:ccc', name: 'Docs', kind: 'app', manager: 'docker', status: 'running', ports: [], confidence: 95,
                    working_dir: '/opt/docs/', data_dir: '/srv/docs', details: { managed: 'true', needs_repair: 'wings', mounts: '/srv/docs/uploads:/app/uploads' } },
                { key: 'docker:ddd', name: 'dokploy.1.abc', kind: 'app', manager: 'docker', status: 'running', ports: [], confidence: 95 },
            ],
            listeners: [
                { proto: 'tcp', address: '0.0.0.0', port: 22, exe: '/usr/sbin/sshd' },
                { proto: 'tcp6', address: '::', port: 443, exe: '/usr/sbin/nginx' },
                { proto: 'tcp', address: '0.0.0.0', port: 80, exe: '/usr/sbin/nginx' },
                { proto: 'tcp', address: '0.0.0.0', port: 5432, exe: '/usr/bin/docker-proxy', cmdline: 'docker-proxy -container-port 5432' },
                { proto: 'tcp', address: '127.0.0.1', port: 6379, exe: '/usr/bin/redis-server' },
                { proto: 'tcp', address: '172.17.0.1', port: 9000, exe: '/usr/bin/thing' },
                { proto: 'tcp', address: '[::ffff:198.51.100.4]', port: 3306, exe: '/usr/sbin/mysqld' },
            ],
            firewall: { backend: 'ufw', installed: true, active: true, default_incoming: 'deny',
                ports: [{ port: 22, proto: 'tcp', exposure: 'open' }, { port: 5432, proto: 'tcp', exposure: 'docker', because: 'published by docker' }],
                rules: [{ verdict: 'allow', ports: [{ start: 22 }], proto: 'tcp', text: '22/tcp ALLOW' }, { verdict: 'deny', ports: [{ start: 8000, end: 8100 }], source: '10.0.0.0/8', ipv6: true, managed: true, text: 'x' }, 'junk'],
                unreadable: 1, notes: ['one note', 5] },
            scheduled: [
                { command: '/usr/bin/certbot renew', schedule: '0 */12 * * *', user: 'root', source: '/etc/cron.d/certbot' },
                { command: 'docker exec serveros-pg-postgres-1 vacuumdb', schedule: '30 3 * * 1-5', source: 'crontab' },
                { command: 'cd /opt/docs && ./backup.sh', schedule: '@daily', source: 'crontab' },
                { command: 'logrotate.service', schedule: 'OnCalendar=*-*-* 00:00:00', source: 'systemd-timer', unit: 'logrotate.timer', description: 'Rotate logs', next_run: '2026-12-04T00:00:00Z', last_run: '2026-12-03 00:00:00' },
                { command: 'apt-daily.service', schedule: 'Mon..Fri *-*-* 6,18:00', source: 'systemd-timer', unit: 'apt-daily.timer' },
                { command: 'fstrim.service', schedule: 'OnBootSec=15min;OnUnitActiveSec=1w', source: 'systemd-timer' },
                { command: '/usr/bin/serverosd tick', schedule: '*/5 * * * *', source: 'crontab' },
                { command: 'weird', schedule: '5 4 1 * 2', source: 'crontab' },
                { command: 'monthly', schedule: '15 2 22 * *', source: 'crontab' },
            ],
            unknown: [], warnings: [],
        },
    });

    const at = (seconds: number) => ({ created_at: now().addSeconds(seconds), updated_at: now().addSeconds(seconds) });
    await DaemonJob.query().create({ id: '00000000-0000-4000-8000-000000000001', machine_id: 201, ...at(0), kind: 'deploy', service: 'shop', state: 'succeeded',
        command: { job: { type: 'deploy', service: 'shop', repo: 'https://github.com/acme/shop', commit: 'abcdef1234567890', port: 3000 } }, result: { commit: 'abcdef123456' }, log: ['built'] });
    await DaemonJob.query().create({ id: '00000000-0000-4000-8000-000000000002', machine_id: 201, ...at(1), kind: 'deploy', service: 'shop', state: 'failed', phase: 'health',
        command: { job: { build: { method: 'dockerfile' }, health: { path: '/up', expected_status: 204 } } },
        error: { phase: 'health', message: 'health check failed', output_tail: ['GET /up returned HTTP 404'] }, log: ['starting', 'waiting'] });
    await DaemonJob.query().create({ id: '00000000-0000-4000-8000-000000000003', machine_id: 201, ...at(2), kind: 'package_install', state: 'failed',
        error: { message: 'E: Could not get lock /var/lib/dpkg/lock-frontend' }, log: ['Reading package lists...'] });
    await DaemonJob.query().create({ id: '00000000-0000-4000-8000-000000000004', machine_id: 201, ...at(3), kind: 'service_exec', service: 'docker:aaa', state: 'failed',
        command: { job: { command: 'env' } }, error: { message: 'exit 1', output_tail: ['SECRET=1'] }, log: ['$ env', 'SECRET=1'] });
    await DaemonJob.query().create({ id: '00000000-0000-4000-8000-000000000005', machine_id: 201, ...at(4), kind: 'discover', state: 'succeeded' });
    await DaemonJob.query().create({ id: '00000000-0000-4000-8000-000000000006', machine_id: 201, ...at(4), kind: 'file_list', state: 'succeeded' });
    await DaemonJob.query().create({ id: '00000000-0000-4000-8000-000000000007', machine_id: 201, ...at(4), kind: 'release', service: 'shop', state: 'running', progress: 40, held: true });

    for (const [i, ago] of [0, 60, 120].entries()) {
        await MachineSample.query().create({ machine_id: 201, ts: Math.floor(now().getTimestamp() / 60) * 60 - ago, samples: 6, cpu: 10 + i, cpu_max: 20 + i, mem_used: 100, mem_max: 200, disk_percent: 40 });
    }
    await MachinePackageUpdate.query().create({ machine_id: 201, name: 'zlib', arch: 'amd64', installed: '1', candidate: '2', security: false });
    await MachinePackageUpdate.query().create({ machine_id: 201, name: 'zlib', arch: 'i386', installed: '1', candidate: '2', security: true });
    await MachinePackageUpdate.query().create({ machine_id: 201, name: 'curl', installed: null, candidate: '8', security: false });
    await Backup.query().forceCreate({ machine_id: 201, backup_destination_id: destination.id, service: 'docker:aaa', service_name: 'shop', trigger: 'scheduled', state: 'succeeded', bytes: 2048, finished_at: now().subHours(9) });
    await Backup.query().forceCreate({ machine_id: 201, service: 'docker:bbb', service_name: 'pg', trigger: 'manual', state: 'failed', error: 'disk full.' });
    await new MaintenanceWindow()
        .forceFill({ workspace_id: workspace.id, machine_id: 201, created_by: workspace.owner_id, state: 'scheduled', reason: 'Kernel update', starts_at: now().addDays(1), ends_at: now().addDays(1).addHours(1) })
        .save();
    await ServiceGroup.put(workspace, new ServiceGroup(), 'Web', [ServiceGroup.serviceRef(machine.id, 'systemd:nginx.service'), ServiceGroup.serviceRef(machine.id, 'docker:aaa')]);
    const project = (await workspace.projects().create({ name: 'Shop' })) as Project;
    await new ProjectNode().forceFill({ project_id: project.id, environment_id: (await project.production()).id, machine_id: 201, name: 'web', kind: 'app' }).save();
    await workspace.forceFill({ dismissed_issues: { 'machine-201-memory': null } }).save();

    return workspace;
}

test('the machine page has the props PHP gives it', async () => {
    travelTo(new Date('2026-12-03T10:00:00Z'));
    const workspace = await seed();
    const owner = (await workspace.related<User>('owner'))!;
    const url = `${workspace.url()}/machines/201`;

    const props = (await actingAs(owner).get(url)).assertOk().inertiaPage().props;
    // Same page props, in the same order, and nothing more (readme, history and templates wait).
    expect(Object.keys(props).filter((key) => PAGE_PROPS.includes(key) || ['readme', 'history', 'templates'].includes(key))).toStrictEqual(PAGE_PROPS);
    expect(pick(props, PAGE_PROPS)).toStrictEqual(pick(fixture('machine_show.json'), PAGE_PROPS));

    const partial = (
        await actingAs(owner)
            .withHeaders({ 'X-Inertia': 'true', 'X-Inertia-Partial-Component': 'workspace/MachineShow', 'X-Inertia-Partial-Data': 'history,range,consoleLock' })
            .get(`${url}?range=7d`)
    )
        .assertOk()
        .inertiaPage().props;
    expect(pick(partial, ['history', 'range', 'consoleLock'])).toStrictEqual(pick(fixture('machine_show_partial.json'), ['history', 'range', 'consoleLock']));

    (await actingAs(owner).getJson(`${url}/jobs/00000000-0000-4000-8000-000000000002`)).assertOk().assertExactJson(fixture('machine_show_job.json'));
});
