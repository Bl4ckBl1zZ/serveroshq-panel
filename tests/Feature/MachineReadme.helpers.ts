/** The readmeMachine() set-up of tests/Feature/MachineReadmeTest.php, shared with the readme fixture test. */
import { randomBytes, randomUUID } from 'node:crypto';
import { now } from '@/server/laravel/clock';
import { Backup } from '@/server/models/Backup';
import { BackupDestination } from '@/server/models/BackupDestination';
import { DaemonJob } from '@/server/models/DaemonJob';
import { Machine } from '@/server/models/Machine';
import { MachineVulnerability } from '@/server/models/MachineVulnerability';
import { ProjectMachine } from '@/server/models/ProjectMachine';
import { Vulnerability } from '@/server/models/Vulnerability';
import type { Workspace } from '@/server/models/Workspace';
import { MachineFactory, WorkspaceFactory } from '@tests/factories';

export const README_COMMIT = '0123456789abcdef0123456789abcdef01234567';

export const GiB = 1024 ** 3;

/** readmeMachine(): [workspace, web-1 (fresh), db-1]. */
export async function readmeMachine(): Promise<[Workspace, Machine, Machine]> {
    const workspace = await WorkspaceFactory.new().create({ slug: 'northwind', name: 'Northwind' });
    const destination = await BackupDestination.forceCreate({ workspace_id: workspace.id, name: 'Storage Box', type: 's3', status: 'ok' });
    const db = await MachineFactory.new().for(workspace).create({ name: 'db-1', provider: 'DigitalOcean' });
    await db.forceFill({ backup_schedule: 'daily', backup_destination_id: destination.id }).save();

    const web = await MachineFactory.new().for(workspace).create({ name: 'web-1', provider: 'Hetzner', ip_address: '203.0.113.20' });
    await web
        .forceFill({
            uid: randomUUID(),
            region: 'fsn1',
            tier: 'CX32',
            last_seen_at: now(),
            cpu_percent: 12,
            memory_used_mb: 2048,
            backup_schedule: 'daily',
            backup_destination_id: destination.id,
            security_updates_count: 3,
            updates_count: 3,
            os_release: { id: 'ubuntu', version_id: '24.04', pretty_name: 'Ubuntu 24.04.1 LTS' },
            facts: {
                os: 'Ubuntu',
                os_version: '24.04.1 LTS',
                cpu_cores: 4,
                memory_bytes: 8 * GiB,
                hostname: 'web-1',
                boot_ts: now().subDays(41).getTimestamp(),
                hosting: { provider: 'Hetzner', region: 'fsn1', instance_type: 'CX32' },
                disks: [
                    { mount: '/', device: '/dev/sda1', fs_type: 'ext4', total_bytes: 160 * GiB },
                    { mount: '/mnt/uploads', device: '/dev/sdb', fs_type: 'ext4', total_bytes: 100 * GiB },
                ],
                security: {
                    ssh: { ports: [22], permit_root_login: 'prohibit-password', password_authentication: false, kbd_interactive_authentication: false, use_pam: true },
                    auto_updates: true,
                },
            },
            disks: [
                { mount: '/', used: 40 * GiB, total: 160 * GiB },
                { mount: '/mnt/uploads', used: 18 * GiB, total: 100 * GiB },
            ],
            app_settings: { shop: { deploy_on_push: true, push_branch: 'main' } },
            inventory: {
                scanned_at: now().getTimestamp(),
                complete: true,
                services: [
                    { key: 'systemd:nginx.service', name: 'nginx', kind: 'proxy', manager: 'systemd', status: 'running', ports: [80, 443], confidence: 95, details: { managed: 'true' } },
                    {
                        key: 'docker:aaa111',
                        name: `serveros-shop-${README_COMMIT.slice(0, 12)}`,
                        kind: 'container',
                        manager: 'docker',
                        status: 'running',
                        ports: [3000],
                        confidence: 95,
                        details: { managed: 'true', image: 'serveros/shop:0123456', mounts: '/mnt/uploads:/app/public/uploads' },
                    },
                    {
                        key: 'docker:bbb222',
                        name: 'serveros-redis-redis-1',
                        kind: 'container',
                        manager: 'docker',
                        status: 'running',
                        ports: [6379],
                        confidence: 95,
                        details: { managed: 'true', image: 'redis:7-alpine', compose_project: 'serveros-redis', backup: 'none' },
                    },
                    { key: 'systemd:fail2ban.service', name: 'fail2ban', kind: 'other', manager: 'systemd', status: 'running', ports: [], confidence: 95, details: [] },
                ],
                listeners: [
                    { proto: 'tcp', address: '0.0.0.0', port: 22, pid: 1, exe: '/usr/sbin/sshd', user: 'root' },
                    { proto: 'tcp', address: '0.0.0.0', port: 80, pid: 2, exe: '/usr/sbin/nginx', user: 'root' },
                    { proto: 'tcp', address: '0.0.0.0', port: 443, pid: 2, exe: '/usr/sbin/nginx', user: 'root' },
                ],
                firewall: {
                    backend: 'ufw',
                    installed: true,
                    active: true,
                    default_incoming: 'deny',
                    ports: [
                        { port: 22, proto: 'tcp', exposure: 'open' },
                        { port: 80, proto: 'tcp', exposure: 'open' },
                        { port: 443, proto: 'tcp', exposure: 'open' },
                    ],
                    rules: [],
                },
                certificates: [
                    {
                        path: '/etc/letsencrypt/live/shop.northwind.dev/cert.pem',
                        subject: 'CN=shop.northwind.dev',
                        issuer: 'R11',
                        not_after: now().addDays(62).getTimestamp(),
                        names: ['shop.northwind.dev'],
                        renewal: 'certbot',
                    },
                ],
                unknown: [],
                warnings: [],
            },
            inventory_scanned_at: now(),
        })
        .save();

    await DaemonJob.create({
        id: randomUUID(),
        machine_id: web.id,
        user_id: workspace.owner_id,
        kind: 'deploy',
        service: 'shop',
        state: 'succeeded',
        command: { job: { type: 'deploy', service: 'shop', repo: 'https://github.com/northwind/shop', commit: README_COMMIT, domains: ['shop.northwind.dev'], port: 3000 } },
        result: [],
    });

    const project = await workspace.projects().create({ name: 'Shop' });
    const environment = await project.production();
    const app = await project.nodes().create({ machine_id: web.id, environment_id: environment.id, name: 'shop', kind: 'app' });
    const cache = await project.nodes().create({ machine_id: web.id, environment_id: environment.id, name: 'redis', kind: 'cache', template: 'redis' });
    const database = await project.nodes().create({ machine_id: db.id, environment_id: environment.id, name: 'postgres', kind: 'database', template: 'postgres' });
    await (await project.links().create({ app_node_id: app.id, resource_node_id: cache.id })).forceFill({ state: 'applied' }).save();
    await (await project.links().create({ app_node_id: app.id, resource_node_id: database.id })).forceFill({ state: 'applied' }).save();
    for (const [i, member] of [web, db].entries()) {
        await ProjectMachine.forceCreate({ project_id: project.id, machine_id: member.id, host: i + 2, listen_port: 51820, public_key: randomBytes(32).toString('base64'), state: 'up' });
    }

    await Backup.forceCreate({
        machine_id: web.id,
        backup_destination_id: destination.id,
        service: 'docker:aaa111',
        service_name: `serveros-shop-${README_COMMIT.slice(0, 12)}`,
        trigger: 'scheduled',
        state: 'succeeded',
        bytes: 2048,
        finished_at: now().subHours(9),
    });

    const openssl = await Vulnerability.create({ cve: 'CVE-2026-1', severity: 'critical', exploited: true });
    const openssl2 = await Vulnerability.create({ cve: 'CVE-2026-2', severity: 'critical' });
    for (const v of [openssl, openssl2]) {
        await MachineVulnerability.create({ machine_id: web.id, vulnerability_id: v.id, source: 'openssl', packages: ['openssl'], fixed_by: '3.0.13-0ubuntu3.5', detected_at: now() });
    }

    return [workspace, (await web.fresh()) as Machine, db];
}

