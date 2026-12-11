/**
 * Rich data for the browser sweep (e2e/specs/sweep.spec.ts), on top of `npm run seed`,
 * e2e/fixtures.ts and e2e/observabilityData.ts. Rows go straight into a SQLite file, so the
 * same data lands in the Next database and in the copy the Laravel oracle serves:
 *
 *   node --import tsx e2e/sweepData.ts <database>
 *
 * Every row has an id from 7000 (strings start with "sweep"), so `remove()` takes them out
 * again. What it adds to workspace "acme" (id 1, owner test@example.com):
 *
 *   members: an admin, a member and a custom role, an invitation and a join request;
 *   machines: app-01 online with facts, inventory, firewall, scheduled tasks, telemetry,
 *     updates, a readme; edge-01 disconnected; staging-01 in maintenance; dev-01 never
 *     connected;
 *   apps and deploys on app-01 (daemon jobs), service samples, a service group;
 *   projects (Shop with an environment, two nodes and a link; Blog empty);
 *   backups (a destination, runs in every state), workflows with runs, fixes,
 *   integrations (Slack, Hetzner), tags, machine policies, API tokens, an MCP OAuth
 *   client, a theme share, an SSH access request;
 *   users for the other pages: a site admin, an unverified user, a user waiting on a
 *   join request, and a workspace that requires Google sign-in.
 */
import Database from 'better-sqlite3';
import crypto from 'node:crypto';
import { encrypt, encryptString } from '@/server/laravel/encrypter';
import { makeSync } from '@/server/laravel/hash';
import { loadEnvFiles } from '@/server/laravel/env';


export const SWEEP = {
    workspace: 'acme',
    owner: { email: 'test@example.com', password: 'password' },
    admin: { email: 'sweep-admin@example.com', password: 'password' },
    member: { email: 'sweep-member@example.com', password: 'password' },
    staff: { email: 'sweep-staff@example.com', password: 'password' },
    unverified: { email: 'sweep-unverified@example.com', password: 'password' },
    joiner: { email: 'sweep-joiner@example.com', password: 'password' },
    google: { email: 'sweep-google@example.com', password: 'password' },
    invitee: { email: 'sweep-invitee@example.com', password: 'password' },
    newbie: { email: 'sweep-newbie@example.com', password: 'password' },
    /** A member of a workspace that requires SSO, signed in with a password. */
    sso: { email: 'sweep-sso@example.com', password: 'password' },
    /** Signs in through the two-factor challenge (the e2e fixtures user loses its two-factor in settings.spec.ts). */
    twoFactor: { email: 'sweep-2fa@example.com', password: 'password', totpSecret: 'KRSXG5CTMVRXEZLUKN2XAZLDOJSXIZLU' },
    welcomeWorkspace: 'sweep-new',
    googleWorkspace: 'sweep-globex',
    staffWorkspace: 'sweep-ops',
    ssoWorkspace: 'sweep-initech',
    ssoUser: 7011,
    ssoConnection: 7001,
    externalService: 7001,
    invitationToken: 'sweep-invitation-token-0000000000000000000000000000000000000000',
    themeToken: 'sweepthemeshare0001',
    oauthClient: 'sweep-oauth-client',
    oauthRedirect: 'http://127.0.0.1:33418/callback',
    agentTask: 7001,
    machines: { online: 7001, offline: 7002, maintenance: 7003, pending: 7004 },
    project: 'sweepshop0001',
    workflow: 7001,
    integration: { slack: 7001, hetzner: 7002 },
    fix: 7001,
    sshAccess: 7001,
    import: 9001,
    statusSlug: 'obs-worker',
    monitor: 9001,
};

function stamp(ms: number): string {
    return new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
}

type Row = Record<string, unknown>;

function insert(db: Database.Database, table: string, row: Row): void {
    const keys = Object.keys(row);
    const values = keys.map((k) => {
        const v = row[k];
        if (v === null || v === undefined) return null;
        if (typeof v === 'boolean') return v ? 1 : 0;
        if (typeof v === 'object') return JSON.stringify(v);
        return v;
    });
    db.prepare(`insert or replace into ${table} (${keys.map((k) => `"${k}"`).join(', ')}) values (${keys.map(() => '?').join(', ')})`).run(...values);
}

const TABLES_BY_ID = [
    'agent_task_queue',
    'agent_tasks',
    'agent_fixes',
    'workflow_runs',
    'workflows',
    'backups',
    'backup_destinations',
    'project_links',
    'project_nodes',
    'project_machines',
    'project_environments',
    'projects',
    'app_installs',
    'app_deploy_hooks',
    'service_groups',
    'service_samples',
    'machine_samples',
    'machine_package_updates',
    'machine_ssh_access',
    'machine_readmes',
    'integration_servers',
    'integrations',
    'mcp_tokens',
    'mcp_oauth_clients',
    'tags',
    'machine_policies',
    'workspace_invitations',
    'workspace_join_requests',
    'workspace_email_domains',
    'workspace_custom_roles',
    'user_workspace',
    'saved_views',
    'activities',
    'theme_shares',
    'machines',
    'workspaces',
    'users',
];

export function remove(file: string): void {
    const db = new Database(file);
    try {
        db.pragma('foreign_keys = OFF');
        db.exec(`delete from daemon_jobs where id like 'sweep-%'`);
        db.exec(`delete from machine_readmes where machine_id >= 7000`);
        db.exec(`delete from taggables where tag_id >= 7000`);
        for (const table of TABLES_BY_ID) db.exec(`delete from ${table} where id >= 7000`);
        db.exec(`delete from theme_shares where token = '${SWEEP.themeToken}'`);
        // seed() puts acme on a plan (the seed leaves it without one).
        db.exec(`update workspaces set plan = null, billing_interval = null where id = 1`);
    } finally {
        db.close();
    }
}

export function seed(file: string): void {
    loadEnvFiles();
    remove(file);
    const db = new Database(file);
    db.pragma('foreign_keys = OFF');
    /** bcrypt of "password", as Laravel writes it. */
    const PASSWORD = makeSync('password', { rounds: 10 });
    // SWEEP_NOW (ms) gives both databases the same clock, so seeded times match to the second.
    const now = Number(process.env.SWEEP_NOW) || Date.now();
    const at = (minutesAgo: number) => stamp(now - minutesAgo * 60_000);
    const created = at(60 * 24 * 30);
    const W = 1;
    const OWNER = 1;

    db.transaction(() => {
        // Workspace: on the top plan (cloud), with an onboarding done.
        db.prepare(`update workspaces set plan = 'business', billing_interval = 'monthly', onboarded_at = coalesce(onboarded_at, ?) where id = ?`).run(created, W);

        // Users.
        const user = (id: number, name: string, email: string, extra: Row = {}) =>
            insert(db, 'users', { id, name, email, email_verified_at: created, password: PASSWORD, created_at: created, updated_at: created, nav_layout: 'sidebar', password_set_at: created, ...extra });
        user(7001, 'Ada Admin', SWEEP.admin.email);
        user(7002, 'Max Member', SWEEP.member.email);
        user(7003, 'Sasha Staff', SWEEP.staff.email, { is_admin: 1 });
        user(7004, 'Una Unverified', SWEEP.unverified.email, { email_verified_at: null });
        user(7005, 'Jo Joiner', SWEEP.joiner.email);
        user(7006, 'Gil Google', SWEEP.google.email);
        user(7007, 'Rita Support', 'sweep-support@example.com');
        user(7008, 'Ivy Invitee', SWEEP.invitee.email);
        user(7009, 'Nia Newbie', SWEEP.newbie.email);
        user(7010, 'Tess Twofactor', SWEEP.twoFactor.email, {
            two_factor_secret: encrypt(SWEEP.twoFactor.totpSecret),
            two_factor_recovery_codes: encrypt(JSON.stringify(['sweeprecover-0000000001'])),
            two_factor_confirmed_at: created,
        });

        // Roles: a custom role, then the memberships.
        insert(db, 'workspace_custom_roles', {
            id: 7001,
            workspace_id: W,
            name: 'Support',
            description: 'Reads everything, restarts services.',
            permissions: ['view_logs', 'restart_services'],
            created_at: created,
            updated_at: created,
        });
        const member = (id: number, userId: number, role: string, extra: Row = {}) =>
            insert(db, 'user_workspace', { id, workspace_id: W, user_id: userId, role, created_at: created, updated_at: created, alert_emails: 'all', weekly_summary: 1, ...extra });
        member(7001, 7001, 'admin');
        member(7002, 7002, 'member', { onboarding_dismissed_at: created });
        member(7003, 7007, 'member', { custom_role_id: 7001 });

        insert(db, 'workspace_invitations', {
            id: 7001,
            workspace_id: W,
            email: SWEEP.invitee.email,
            role: 'member',
            // Stored hashed; the link carries the plain token.
            token: crypto.createHash('sha256').update(SWEEP.invitationToken).digest('hex'),
            invited_by: OWNER,
            expires_at: stamp(now + 6 * 86_400_000),
            created_at: at(60),
            updated_at: at(60),
        });
        insert(db, 'workspace_join_requests', { id: 7001, workspace_id: W, user_id: 7005, domain: 'example.com', state: 'pending', created_at: at(30), updated_at: at(30) });

        // The staff user's own workspace, and a workspace that requires Google sign-in.
        insert(db, 'workspaces', { id: 7001, owner_id: 7003, name: 'Ops', slug: SWEEP.staffWorkspace, created_at: created, updated_at: created, onboarded_at: created, plan: 'business', billing_interval: 'monthly' });
        insert(db, 'user_workspace', { id: 7010, workspace_id: 7001, user_id: 7003, role: 'owner', created_at: created, updated_at: created });
        // Globex asks its members to sign in with Google (its owner is exempt): Gil signed in with a password.
        insert(db, 'workspaces', { id: 7002, owner_id: 7003, name: 'Globex', slug: SWEEP.googleWorkspace, created_at: created, updated_at: created, onboarded_at: created, require_google_sign_in: 1 });
        insert(db, 'user_workspace', { id: 7011, workspace_id: 7002, user_id: 7003, role: 'owner', created_at: created, updated_at: created });
        insert(db, 'user_workspace', { id: 7012, workspace_id: 7002, user_id: 7006, role: 'member', created_at: created, updated_at: created });
        insert(db, 'workspace_email_domains', { id: 7001, workspace_id: 7002, domain: 'globex.example', token: 'sweep-domain-token', verified_at: created, created_at: created, updated_at: created });
        // A workspace that hasn't been through the welcome steps yet.
        insert(db, 'workspaces', { id: 7003, owner_id: 7009, name: 'Newco', slug: SWEEP.welcomeWorkspace, created_at: at(5), updated_at: at(5), onboarded_at: null, trial_ends_at: stamp(now + 14 * 86_400_000) });
        insert(db, 'user_workspace', { id: 7013, workspace_id: 7003, user_id: 7009, role: 'owner', created_at: at(5), updated_at: at(5) });
        // Initech requires SSO and has two connections (its sign-in link offers a choice); Sam signed in with a password.
        user(SWEEP.ssoUser, 'Sam Single', SWEEP.sso.email);
        insert(db, 'workspaces', { id: 7004, owner_id: 7003, name: 'Initech', slug: SWEEP.ssoWorkspace, created_at: created, updated_at: created, onboarded_at: created, require_sso: 1 });
        insert(db, 'user_workspace', { id: 7014, workspace_id: 7004, user_id: 7003, role: 'owner', created_at: created, updated_at: created });
        insert(db, 'user_workspace', { id: 7015, workspace_id: 7004, user_id: SWEEP.ssoUser, role: 'member', created_at: created, updated_at: created });
        const ssoConnection = (id: number, uid: string, name: string, issuer: string) =>
            insert(db, 'workspace_sso_connections', { id, workspace_id: 7004, uid, type: 'oidc', name, enabled: 1, issuer, client_id: `sweep-${uid}`, created_at: created, updated_at: created });
        ssoConnection(SWEEP.ssoConnection, 'sweepsso0001', 'Okta', 'https://okta.example.com');
        ssoConnection(7002, 'sweepsso0002', 'Microsoft Entra ID', 'https://login.microsoftonline.example.com/initech/v2.0');

        // Machine policies and tags.
        insert(db, 'machine_policies', { id: 7001, workspace_id: W, name: 'Default', is_default: 1, position: 0, created_at: created, updated_at: created });
        insert(db, 'machine_policies', {
            id: 7002,
            workspace_id: W,
            name: 'Staging',
            is_default: 0,
            updates: 'manual',
            log_ip_masking: 'last_octet',
            applies_to: [{ field: 'environment', value: 'staging' }],
            position: 1,
            created_at: created,
            updated_at: created,
        });
        const tag = (id: number, name: string, color: string, description: string | null) =>
            insert(db, 'tags', { id, workspace_id: W, name, key: name.toLowerCase().replace(/\s+/g, '-'), color, description, created_at: created, updated_at: created });
        tag(7001, 'Customer facing', 'green', 'Anything a customer can reach.');
        tag(7002, 'EU', 'blue', null);
        tag(7003, 'Legacy', 'amber', 'Move off before spring.');

        // An external service: something the apps use that doesn't run on the machines.
        insert(db, 'external_services', {
            id: SWEEP.externalService,
            workspace_id: W,
            name: 'Main database',
            kind: 'database',
            provider: 'PlanetScale',
            logo: 'planetscale',
            url: 'db.example.com:3306',
            notes: 'The shop’s orders and customers.',
            created_by: OWNER,
            created_at: created,
            updated_at: created,
        });

        // Machines in every state.
        const machine = (id: number, row: Row) =>
            insert(db, 'machines', {
                id,
                workspace_id: W,
                provider: 'Hetzner',
                environment: 'production',
                services_count: 0,
                backup_schedule: 'off',
                maintenance_public: 1,
                policy_pending: 0,
                provider_manual: 0,
                region_manual: 0,
                updates_count: 0,
                security_updates_count: 0,
                reboot_required: 0,
                updates_complete: 1,
                created_at: created,
                updated_at: created,
                ...row,
            });
        const seen = Math.floor(now / 1000);
        machine(7001, {
            name: 'app-01',
            ip_address: '203.0.113.50',
            region: 'fsn1',
            services_count: 5,
            memory_used_mb: 5120,
            cpu_percent: 37,
            last_backup_at: at(90),
            uid: 'sweep-uid-app-01',
            certificate_serial: 'sweep-serial-1',
            daemon_version: '0.9.4',
            connected_at: at(60 * 24 * 12),
            last_seen_at: at(0),
            telemetry_ts: seen - 5,
            load_1: 0.42,
            load_5: 0.61,
            load_15: 0.55,
            processes: 214,
            net_rx_rate: 120_400,
            net_tx_rate: 340_800,
            disk_percent: 64,
            updates_count: 3,
            security_updates_count: 1,
            updates_checked_at: at(120),
            reboot_required: 1,
            backup_schedule: 'daily',
            backup_destination_id: 7001,
            machine_policy_id: 7001,
            os_release: { id: 'ubuntu', version_id: '24.04', pretty_name: 'Ubuntu 24.04.1 LTS' },
            service_labels: { 'docker:aaa': 'Shop' },
            service_stats: {
                'docker:aaa': { cpu: 3.5, memUsed: 412_000_000, pids: 12, netRx: 1200, netTx: 3400 },
                'docker:bbb': { cpu: 1.2, memUsed: 268_000_000, pids: 8, netRx: 200, netTx: 100 },
                'systemd:nginx.service': { cpu: 0.4, memUsed: 24_000_000, pids: 3, netRx: 900, netTx: 2800 },
            },
            disks: [
                { mount: '/', used: 64_000_000_000, total: 100_000_000_000 },
                { mount: '/srv', used: 120_000_000_000, total: 400_000_000_000 },
            ],
            facts: {
                hostname: 'app-01',
                os: 'linux',
                arch: 'amd64',
                kernel: '6.8.0-49-generic',
                cpu_model: 'AMD EPYC 7502P',
                cpu_cores: 4,
                memory_bytes: 8_589_934_592,
                docker_version: '27.3.1',
                interfaces: [
                    { name: 'eth0', addresses: ['203.0.113.50/24'] },
                    { name: 'docker0', addresses: ['172.17.0.1/16'] },
                ],
                disks: [
                    { mount: '/', device: '/dev/sda1', fs_type: 'ext4', total_bytes: 100_000_000_000 },
                    { mount: '/srv', device: '/dev/sdb1', fs_type: 'xfs', total_bytes: 400_000_000_000 },
                ],
                security: {
                    ssh: { ports: [22], permit_root_login: 'prohibit-password', password_authentication: false, kbd_interactive_authentication: false, use_pam: true },
                    logins: { window_secs: 7200, failed: 14, sources: 3, root: 2, accepted_password: 0 },
                },
            },
            inventory: {
                scanned_at: seen - 600,
                complete: true,
                services: [
                    { key: 'systemd:nginx.service', name: 'nginx', kind: 'proxy', manager: 'systemd', status: 'running', ports: [80, 443], confidence: 95, details: { managed: 'true' }, working_dir: '/etc/nginx' },
                    { key: 'docker:aaa', name: 'serveros-shop-abcdef123456', kind: 'app', manager: 'docker', status: 'running', ports: [3000], confidence: 99, details: { managed: 'true', image: 'ghcr.io/acme/shop:1.4.2' } },
                    {
                        key: 'docker:bbb',
                        name: 'serveros-pg-postgres-1',
                        kind: 'database',
                        manager: 'docker',
                        status: 'running',
                        ports: [5432],
                        confidence: 95,
                        working_dir: '/var/lib/serveros/jobs/pg',
                        origin: 'created',
                        details: { managed: 'true', image: 'postgres:17', mounts: '/srv/pg/data:/var/lib/postgresql/data' },
                    },
                    { key: 'docker:ccc', name: 'serveros-redis-cache-1', kind: 'cache', manager: 'docker', status: 'running', ports: [6379], confidence: 95, details: { managed: 'true', image: 'redis:7' } },
                    { key: 'systemd:cron.service', name: 'cron', kind: 'other', manager: 'systemd', status: 'stopped', ports: [], confidence: 80, details: [] },
                ],
                listeners: [
                    { proto: 'tcp', address: '0.0.0.0', port: 22, exe: '/usr/sbin/sshd' },
                    { proto: 'tcp', address: '0.0.0.0', port: 80, exe: '/usr/sbin/nginx' },
                    { proto: 'tcp6', address: '::', port: 443, exe: '/usr/sbin/nginx' },
                    { proto: 'tcp', address: '127.0.0.1', port: 5432, exe: '/usr/bin/docker-proxy', cmdline: 'docker-proxy -container-port 5432' },
                ],
                firewall: {
                    backend: 'ufw',
                    installed: true,
                    active: true,
                    default_incoming: 'deny',
                    ports: [
                        { port: 22, proto: 'tcp', exposure: 'open' },
                        { port: 443, proto: 'tcp', exposure: 'open' },
                    ],
                    rules: [
                        { verdict: 'allow', ports: [{ start: 22 }], proto: 'tcp', text: '22/tcp ALLOW' },
                        { verdict: 'allow', ports: [{ start: 80 }, { start: 443 }], proto: 'tcp', text: '80,443/tcp ALLOW' },
                    ],
                },
                scheduled: [
                    { command: '/usr/bin/certbot renew', schedule: '0 */12 * * *', user: 'root', source: '/etc/cron.d/certbot' },
                    { command: 'docker exec serveros-pg-postgres-1 vacuumdb', schedule: '30 3 * * 1-5', source: 'crontab' },
                    { command: 'logrotate.service', schedule: 'OnCalendar=*-*-* 00:00:00', source: 'systemd-timer', unit: 'logrotate.timer', description: 'Rotate logs' },
                ],
            },
            inventory_scanned_at: at(10),
        });
        machine(7002, {
            name: 'edge-01',
            ip_address: '198.51.100.40',
            provider: 'Vultr',
            region: 'ams',
            services_count: 2,
            memory_used_mb: 812,
            cpu_percent: 4,
            uid: 'sweep-uid-edge-01',
            daemon_version: '0.9.1',
            connected_at: at(60 * 24 * 40),
            last_seen_at: at(60 * 5),
            disconnected_at: at(60 * 5),
        });
        machine(7003, {
            name: 'staging-01',
            ip_address: '198.51.100.21',
            provider: 'Linode',
            environment: 'staging',
            services_count: 3,
            memory_used_mb: 1434,
            cpu_percent: 12,
            uid: 'sweep-uid-staging-01',
            daemon_version: '0.9.4',
            connected_at: at(60 * 24 * 3),
            last_seen_at: at(0),
            telemetry_ts: seen - 8,
            maintenance_until: stamp(now + 2 * 3_600_000),
            maintenance_reason: 'Upgrading PostgreSQL',
            machine_policy_id: 7002,
        });
        machine(7004, { name: 'dev-01', ip_address: '192.0.2.14', provider: 'DigitalOcean', environment: 'development' });
        db.prepare(`insert into taggables (tag_id, taggable_type, taggable_id) values (7001, 'App\\Models\\Machine', 7001), (7002, 'App\\Models\\Machine', 7001), (7003, 'App\\Models\\Machine', 7002)`).run();

        // Telemetry for app-01: an hour of machine samples and service samples.
        for (let i = 0; i < 60; i++) {
            const ts = Math.floor((now - (60 - i) * 60_000) / 60_000) * 60;
            insert(db, 'machine_samples', {
                id: 7000 + i,
                machine_id: 7001,
                ts,
                samples: 12,
                cpu: 20 + ((i * 7) % 30),
                cpu_max: 45 + ((i * 11) % 40),
                mem_used: 4_800_000_000 + ((i * 13) % 20) * 20_000_000,
                mem_max: 8_589_934_592,
                disk_percent: 64,
                load_1: 0.3 + (i % 5) / 10,
                load_5: 0.5,
                load_15: 0.55,
                processes: 210 + (i % 9),
                net_rx: 100_000 + i * 1000,
                net_tx: 300_000 + i * 2000,
            });
            insert(db, 'service_samples', { id: 7000 + i, machine_id: 7001, service: 'docker:aaa', ts, cpu: 2 + (i % 6), mem_used: 400_000_000 + (i % 7) * 4_000_000, net_rx: 1000 + i, net_tx: 3000 + i, pids: 12 });
        }

        insert(db, 'service_groups', { id: 7001, workspace_id: W, name: 'Shop stack', services: ['machine:7001:docker:aaa', 'machine:7001:docker:bbb', 'machine:7001:docker:ccc'], created_at: created, updated_at: created });

        // Package updates.
        const pkg = (id: number, name: string, installed: string, candidate: string, security: number) =>
            insert(db, 'machine_package_updates', { id, machine_id: 7001, name, arch: 'amd64', installed, candidate, security, created_at: at(120), updated_at: at(120) });
        pkg(7001, 'openssl', '3.0.13-0ubuntu3.3', '3.0.13-0ubuntu3.4', 1);
        pkg(7002, 'curl', '8.5.0-2ubuntu10.4', '8.5.0-2ubuntu10.5', 0);
        pkg(7003, 'tzdata', '2024a-3ubuntu1.1', '2024b-0ubuntu0.24.04', 0);

        // Apps and deploys on app-01.
        const job = (id: string, row: Row) =>
            insert(db, 'daemon_jobs', { id, machine_id: 7001, user_id: OWNER, held: 0, created_at: row.created_at ?? at(30), updated_at: row.finished_at ?? at(30), ...row });
        job('sweep-deploy-1', { kind: 'deploy', service: 'docker:aaa', state: 'succeeded', phase: 'done', progress: 100, log: [], result: { image: 'ghcr.io/acme/shop:1.4.2' }, created_at: at(180), finished_at: at(176), trigger: 'manual' });
        job('sweep-deploy-2', { kind: 'deploy', service: 'docker:aaa', state: 'failed', phase: 'build', progress: 40, log: [], error: 'The build failed: npm ERR! missing script: build', created_at: at(90), finished_at: at(88), trigger: 'git.push' });
        job('sweep-deploy-3', { kind: 'deploy', service: 'docker:aaa', state: 'succeeded', phase: 'done', progress: 100, log: [], result: { image: 'ghcr.io/acme/shop:1.4.3' }, created_at: at(20), finished_at: at(17), trigger: 'manual' });
        job('sweep-restart-1', { kind: 'restart', service: 'systemd:nginx.service', state: 'succeeded', log: [], created_at: at(12), finished_at: at(12) });
        insert(db, 'app_installs', { id: 7001, workspace_id: W, machine_id: 7001, user_id: OWNER, daemon_job_id: 'sweep-deploy-1', template: 'node', source: 'repository', created_at: at(180) });
        insert(db, 'app_installs', { id: 7002, workspace_id: W, machine_id: 7001, user_id: OWNER, daemon_job_id: null, template: 'postgres', source: 'template', created_at: at(60 * 24 * 10) });


        // Projects.
        insert(db, 'projects', { id: 7001, workspace_id: W, uid: SWEEP.project, name: 'Shop', created_at: created, updated_at: created });
        insert(db, 'projects', { id: 7002, workspace_id: W, uid: 'sweepblog0001', name: 'Blog', created_at: created, updated_at: created });
        insert(db, 'project_environments', { id: 7001, project_id: 7001, name: 'production', position: 0, created_at: created, updated_at: created });
        insert(db, 'project_environments', { id: 7002, project_id: 7002, name: 'production', position: 0, created_at: created, updated_at: created });
        insert(db, 'project_nodes', { id: 7001, project_id: 7001, machine_id: 7001, environment_id: 7001, name: 'web', kind: 'app', template: 'node', created_at: created, updated_at: created });
        insert(db, 'project_nodes', { id: 7002, project_id: 7001, machine_id: 3, environment_id: 7001, name: 'db', kind: 'database', template: 'postgres', created_at: created, updated_at: created });
        insert(db, 'project_links', { id: 7001, project_id: 7001, app_node_id: 7001, resource_node_id: 7002, env: ['DATABASE_URL'], state: 'applied', created_at: created, updated_at: created });

        // Backups.
        insert(db, 'backup_destinations', {
            id: 7001,
            workspace_id: W,
            name: 'Storage Box',
            type: 's3',
            settings: encryptString(JSON.stringify({ endpoint: 'https://fsn1.your-objectstorage.com', region: 'fsn1', bucket: 'acme-backups', key: 'AKIASWEEP', secret: 'sweep-secret' })),
            status: 'ready',
            created_at: created,
            updated_at: created,
        });
        const backup = (id: number, machineId: number, service: string, name: string, state: string, minutesAgo: number, extra: Row = {}) =>
            insert(db, 'backups', {
                id,
                machine_id: machineId,
                backup_destination_id: 7001,
                service,
                service_name: name,
                trigger: 'scheduled',
                state,
                created_at: at(minutesAgo),
                updated_at: at(minutesAgo),
                ...extra,
            });
        backup(7001, 7001, 'docker:bbb', 'serveros-pg-postgres-1', 'succeeded', 90, { bytes: 482_000_000, location: 's3://acme-backups/app-01/pg.tar.zst', finished_at: at(88), snapshot: 'a1b2c3d4' });
        backup(7002, 7001, 'docker:ccc', 'serveros-redis-cache-1', 'failed', 60 * 25, { error: 'The destination refused the upload.', finished_at: at(60 * 25 - 1) });
        backup(7003, 3, 'docker:abc123abc123', 'shop-db', 'running', 2);
        backup(7004, 7001, 'docker:bbb', 'serveros-pg-postgres-1', 'succeeded', 60 * 24 + 90, { bytes: 471_000_000, trigger: 'manual', finished_at: at(60 * 24 + 88), snapshot: 'e5f6a7b8' });

        // Workflows and runs.
        const graph = {
            nodes: [
                { id: 'trigger', kind: 'trigger', x: 0, y: 0, title: '', description: '', rules: { event: 'manual' } },
                { id: 'restart', kind: 'restart', x: 0, y: 200, title: '', description: '', rules: { machine_id: 7001, service: 'docker:aaa' } },
                { id: 'alert', kind: 'alert', x: 0, y: 400, title: '', description: '', rules: { subject: '{{workflow}}: {{trigger}}', message: 'Restarted', tone: 'good' } },
            ],
            edges: [
                { id: 'e1', source: 'trigger', port: 'out', target: 'restart' },
                { id: 'e2', source: 'restart', port: 'out', target: 'alert' },
            ],
        };
        insert(db, 'workflows', { id: 7001, workspace_id: W, run_as: OWNER, name: 'Restart shop', description: 'Restarts the shop and says so.', enabled: 1, trigger: 'manual', graph, created_at: created, updated_at: created, last_run_at: at(3), internal: 0 });
        const nightly = {
            nodes: [
                { id: 'trigger', kind: 'trigger', x: 0, y: 0, title: '', description: '', rules: { event: 'schedule', cron: '0 3 * * *' } },
                { id: 'alert', kind: 'alert', x: 0, y: 200, title: '', description: '', rules: { subject: 'Nightly check', message: 'All good.', tone: 'good' } },
            ],
            edges: [{ id: 'e1', source: 'trigger', port: 'out', target: 'alert' }],
        };
        insert(db, 'workflows', { id: 7002, workspace_id: W, run_as: OWNER, name: 'Nightly check', description: null, enabled: 0, trigger: 'schedule', graph: nightly, created_at: created, updated_at: created, internal: 0 });
        const run = (id: number, state: string, startedAgo: number, finishedAgo: number | null, steps: Row) =>
            insert(db, 'workflow_runs', {
                id,
                workflow_id: 7001,
                user_id: OWNER,
                state,
                trigger: { kind: 'manual', summary: 'Run by hand', data: [] },
                graph,
                steps,
                frontier: [],
                logs: [],
                started_at: at(startedAgo),
                finished_at: finishedAgo === null ? null : at(finishedAgo),
            });
        run(7001, 'succeeded', 3, 2, {
            trigger: { state: 'succeeded', message: 'Started', port: 'out', edges: ['e1'] },
            restart: { state: 'succeeded', message: 'Restarted shop', port: 'out', edges: ['e2'] },
            alert: { state: 'succeeded', message: 'Sent', port: 'out', edges: [] },
        });
        run(7002, 'failed', 60 * 5, 60 * 5 - 1, {
            trigger: { state: 'succeeded', message: 'Started', port: 'out', edges: ['e1'] },
            restart: { state: 'failed', message: 'app-01 didn’t answer.', port: 'failed', edges: [] },
        });

        // A coding agent task: an internal workflow with one agent run that finished.
        const agentGraph = {
            nodes: [
                { id: 'trigger', kind: 'trigger', x: 0, y: 0, title: '', description: '', rules: { event: 'manual' } },
                { id: 'agent', kind: 'agent', x: 0, y: 200, title: '', description: '', rules: { machine_id: 7001, service: 'docker:aaa', agent: 'claude', prompt: 'Fix the coupon total at checkout.', repo: '', branch: 'main', pull_request: false, minutes: 15 } },
            ],
            edges: [{ id: 'e1', source: 'trigger', port: 'out', target: 'agent' }],
        };
        insert(db, 'workflows', { id: 7003, workspace_id: W, run_as: OWNER, name: 'Fix the coupon total', description: null, enabled: 1, trigger: 'manual', graph: agentGraph, created_at: at(50), updated_at: at(40), internal: 1 });
        insert(db, 'agent_tasks', {
            id: 7001,
            workspace_id: W,
            user_id: OWNER,
            workflow_id: 7003,
            machine_id: 7001,
            service: 'docker:aaa',
            title: 'Fix the coupon total',
            prompt: 'Fix the coupon total at checkout.\nAdd a test.',
            agent: 'claude',
            branch: 'main',
            pull_request: 0,
            agents: 1,
            created_at: at(50),
            updated_at: at(40),
        });
        insert(db, 'workflow_runs', {
            id: 7003,
            workflow_id: 7003,
            user_id: OWNER,
            state: 'succeeded',
            trigger: { kind: 'agent_task', summary: 'Fix the coupon total', data: { turn: 'run-7003', base: 'main' } },
            graph: agentGraph,
            steps: {
                trigger: { state: 'succeeded', message: 'Started', port: 'out', edges: ['e1'] },
                agent: { state: 'succeeded', message: 'Done', port: 'out', edges: [], summary: 'The coupon was applied twice. Fixed the total and added a test.' },
            },
            frontier: [],
            logs: [],
            started_at: at(50),
            finished_at: at(40),
        });

        // Fixes.
        insert(db, 'agent_fixes', {
            id: 7001,
            workspace_id: W,
            machine_id: 7001,
            service_key: 'docker:aaa',
            service_name: 'serveros-shop-abcdef123456',
            user_id: OWNER,
            source: 'manual',
            note: 'The shop keeps restarting.',
            state: 'waiting',
            title: 'Shop runs out of memory',
            cause: 'The container hits its 512 MB limit during image resizing.',
            explanation: 'Restarting clears the leak for a few hours. Raise the limit or resize images in a queue.',
            confidence: 'high',
            evidence: { logs: ['FATAL ERROR: Reached heap limit Allocation failed', 'npm ERR! code ELIFECYCLE'], errors: ['OOMKilled'] },
            actions: [{ type: 'restart', service: 'docker:aaa', why: 'Clears the leak now.' }],
            model: 'claude-sonnet',
            created_at: at(15),
            updated_at: at(14),
        });
        insert(db, 'agent_fixes', {
            id: 7002,
            workspace_id: W,
            machine_id: 1,
            service_key: 'systemd:nginx.service',
            service_name: 'nginx',
            user_id: OWNER,
            source: 'alert',
            state: 'fixed',
            title: 'nginx stopped after a config change',
            cause: 'A typo in the site config.',
            explanation: 'Reloaded nginx after the config was fixed.',
            confidence: 'medium',
            evidence: { logs: [], errors: [] },
            actions: [{ type: 'reload', service: 'systemd:nginx.service' }],
            results: [{ ok: true, message: 'Reloaded' }],
            decided_by: OWNER,
            decided_at: at(60 * 26),
            finished_at: at(60 * 26 - 1),
            created_at: at(60 * 26 + 5),
            updated_at: at(60 * 26 - 1),
        });

        // An SSH access request.
        insert(db, 'machine_ssh_access', {
            id: 7001,
            workspace_id: W,
            machine_id: 7001,
            user_id: 7002,
            email: SWEEP.member.email,
            name: 'Max Member',
            external: 0,
            login: 'max',
            public_key: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAID3ubrWIidC40h+ZxYSYIaudOGNpgpQmmMymSHis6Jzp max@laptop',
            key_type: 'ssh-ed25519',
            fingerprint: 'SHA256:/0yqGWgTMB6OHeRdsuaadhD9R0nY0bhZ6qo/LJkfJXU',
            key_comment: 'max@laptop',
            state: 'requested',
            note: 'Looking at the queue',
            requested_at: at(40),
            created_at: at(40),
            updated_at: at(40),
        });

        // Integrations.
        insert(db, 'integrations', {
            id: 7001,
            workspace_id: W,
            provider: 'slack',
            label: 'Acme Slack',
            credentials: encryptString(JSON.stringify({ bot_token: 'xoxb-sweep', team_id: 'T0SWEEP' })),
            fingerprint: 'sweep-slack',
            meta: { team: 'Acme' },
            status: 'connected',
            last_checked_at: at(10),
            created_by: OWNER,
            created_at: created,
            updated_at: created,
        });
        insert(db, 'integrations', {
            id: 7002,
            workspace_id: W,
            provider: 'hetzner',
            label: 'Hetzner Cloud',
            credentials: encryptString(JSON.stringify({ token: 'sweep-hetzner-token' })),
            fingerprint: 'sweep-hetzner',
            meta: { project: 'acme' },
            status: 'connected',
            last_checked_at: at(10),
            created_by: OWNER,
            created_at: created,
            updated_at: created,
        });

        // API tokens and an MCP client.
        const token = (id: number, audience: string, name: string, lastUsed: number | null) =>
            insert(db, 'mcp_tokens', {
                id,
                workspace_id: W,
                user_id: OWNER,
                kind: 'key',
                name,
                scopes: ['read', 'write'],
                token_hash: crypto.createHash('sha256').update(`sweep-${id}`).digest('hex'),
                token_prefix: `sos_${String(id).padStart(4, '0')}`,
                last_used_at: lastUsed === null ? null : at(lastUsed),
                last_used_ip: lastUsed === null ? null : '203.0.113.7',
                created_at: created,
                updated_at: created,
                audience,
            });
        token(7001, 'api', 'Deploy script', 45);
        token(7002, 'workspace', 'Claude Desktop', 5);
        insert(db, 'mcp_oauth_clients', {
            id: 7001,
            client_id: SWEEP.oauthClient,
            name: 'Claude Code',
            redirect_uris: [SWEEP.oauthRedirect],
            client_uri: 'https://claude.com',
            created_at: at(5),
            updated_at: at(5),
        });

        insert(db, 'theme_shares', {
            id: 7001,
            token: SWEEP.themeToken,
            workspace_id: W,
            user_id: OWNER,
            name: 'Harbour',
            css: ':root { --primary: oklch(0.55 0.15 230); }',
            imports: 0,
            created_at: created,
            updated_at: created,
        });

        // More activity for the Activity page.
        const activity = (id: number, action: string, subject: string, minutesAgo: number, machineId: number | null, userId: number | null) =>
            insert(db, 'activities', {
                id,
                workspace_id: W,
                user_id: userId,
                machine_id: machineId,
                action,
                subject,
                meta: null,
                created_at: at(minutesAgo),
                actor_name: userId === null ? null : 'Test User',
                actor_email: userId === null ? null : 'test@example.com',
                source: userId === null ? null : 'web',
            });
        activity(7001, 'deploy.succeeded', 'shop', 17, 7001, OWNER);
        activity(7002, 'deploy.failed', 'shop', 88, 7001, OWNER);
        activity(7003, 'backup.failed', 'serveros-redis-cache-1', 60 * 25, 7001, null);
        activity(7004, 'machine.disconnected', 'edge-01', 60 * 5, 7002, null);
        activity(7005, 'member.added', 'Max Member', 60 * 24 * 2, null, OWNER);
    })();
    db.close();
}

/**
 * app-01's readme, written the way WriteMachineReadme writes it on an install with no AI model
 * (as e2e/fixtures.ts does for web-01). Without it the Readme tab queues WriteMachineReadme,
 * which runs inline on the sync queue. Uses the app's models, so DB_DATABASE must name `file`.
 */
export async function seedReadme(): Promise<void> {
    const { connect } = await import('@/server/db');
    const { now } = await import('@/server/laravel/clock');
    await import('@/server/models');
    await connect();
    const { Machine } = await import('@/server/models/Machine');
    const { MachineReadme } = await import('@/server/models/MachineReadme');
    const { ReadmeFacts } = await import('@/server/support/Machines/Readme/ReadmeFacts');
    const { ReadmeWords } = await import('@/server/support/Machines/Readme/ReadmeWords');
    const machine = await Machine.query().with('workspace').where('id', SWEEP.machines.online).first();
    if (machine === null) return;
    const facts = await new ReadmeFacts().build(machine);
    const written = ReadmeWords.fallback(facts, 'no_model');
    const readme = await MachineReadme.query().firstOrNew({ machine_id: machine.id });
    await readme
        .forceFill({ state: MachineReadme.READY, facts_hash: ReadmeWords.hash(facts), sections: written.sections, source: written.source, model: written.model, reason: written.reason, generated_at: now() })
        .save();
}

if (process.argv[1]?.endsWith('sweepData.ts')) {
    const file = process.argv[2];
    if (!file) throw new Error('Usage: node --import tsx e2e/sweepData.ts <database>');
    seed(file);
    process.env.DB_CONNECTION = 'sqlite';
    process.env.DB_DATABASE = file;
    seedReadme().then(
        () => {
            console.log(`Seeded the sweep rows into ${file}.`);
            process.exit(0);
        },
        (e) => {
            console.error(e);
            process.exit(1);
        },
    );
}
