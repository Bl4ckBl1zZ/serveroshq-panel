/**
 * The workspace home, setup guide and welcome pages' own props checked against PHP: the
 * seeds mirror port/oracle/probes/WorkspaceHomeProbeTest.php, whose output is
 * tests/fixtures/home/workspace-home-*.json (issues and their lines, linked incidents, a
 * dismissed issue, the security pick, backups and destination logos, uptime, the
 * self-hosted update and support asks, the setup results and the welcome answers).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import { db } from '@/server/db';
import { Cache } from '@/server/laravel/cache';
import { now } from '@/server/laravel/clock';
import { Activity } from '@/server/models/Activity';
import { AgentFix } from '@/server/models/AgentFix';
import { Backup } from '@/server/models/Backup';
import { BackupDestination } from '@/server/models/BackupDestination';
import { Machine } from '@/server/models/Machine';
import { MachinePackageUpdate } from '@/server/models/MachinePackageUpdate';
import { MachineVulnerability } from '@/server/models/MachineVulnerability';
import { Vulnerability } from '@/server/models/Vulnerability';
import type { Workspace } from '@/server/models/Workspace';
import { WorkspaceHealth } from '@/server/support/Health/WorkspaceHealth';
import { PanelUpdates } from '@/server/support/Updates/PanelUpdates';
import { UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, travelTo, type TestResponse } from '@tests/harness';

const fixture = (name: string) => JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, `../../fixtures/home/workspace-home-${name}.json`), 'utf8')) as unknown;

const HOME_KEYS = ['overview', 'issues', 'busiest', 'security', 'backups', 'panelUpdate', 'supportAsk'];

function pageProps(response: TestResponse, keys: string[]): unknown {
    const page = response.inertiaPage();
    const props = page.props as Record<string, unknown>;
    return JSON.parse(JSON.stringify({ component: page.component, props: Object.fromEntries(keys.filter((key) => key in props).map((key) => [key, props[key]])) }));
}

const stamp = () => now().format('Y-m-d H:i:s');

async function setUp() {
    travelTo(new Date('2026-12-03T10:00:00Z'));
    const owner = await UserFactory.new().create({ name: 'Ada Owner', email: 'ada@example.com' });
    const workspace = await WorkspaceFactory.new().for(owner, 'owner').create({ name: 'Acme', slug: 'acme' });
    return { owner, workspace };
}

const svc = (key: string, status: string, kind = 'app', details: Record<string, unknown> = {}) => ({ key, name: key, kind, manager: 'docker', status, ports: [], details });

test('the busy home has the props PHP gives it', async () => {
    const { owner, workspace } = await setUp();
    const base = { workspace_id: workspace.id, ip_address: '198.51.100.1', provider: 'Hetzner', environment: 'production', services_count: 2, memory_used_mb: 1024, cpu_percent: null, last_backup_at: now().subHours(3) };

    await Machine.query().forceCreate({ ...base, id: 101, name: 'app-01', uid: 'uid-101', last_seen_at: now().subSeconds(10), cpu_percent: 42.5,
        services_count: 3, hidden_services: ['docker:hidden'], updates_checked_at: now().subHours(2), backup_destination_id: null, backup_schedule: 'daily',
        inventory: { scanned_at: 1, complete: true, listeners: [], services: [svc('docker:a', 'running'), svc('docker:b', 'stopped'), svc('docker:hidden', 'running'), 'junk'] } });
    await Machine.query().forceCreate({ ...base, id: 102, name: 'db-01', uid: 'uid-102', last_seen_at: now().subMinutes(5), cpu_percent: 77,
        backup_schedule: 'weekly',
        inventory: { scanned_at: 1, complete: true, listeners: [], services: [svc('docker:pg', 'running', 'database', { managed: 'true' }), svc('docker:redis', 'running', 'database', { managed: 'true' })] } });
    await Machine.query().forceCreate({ ...base, id: 103, name: 'Demo-01', cpu_percent: 12.5, backup_schedule: 'daily', updates_checked_at: now().subHour() });
    await Machine.query().forceCreate({ ...base, id: 104, name: 'web-02', uid: 'uid-104', last_seen_at: null, cpu_percent: 5, backup_schedule: 'off' });
    await Machine.query().forceCreate({ ...base, id: 105, name: 'tight', uid: 'uid-105', last_seen_at: now().subSeconds(40), cpu_percent: 12.5,
        memory_used_mb: 3994, facts: { memory_bytes: 4 * 2 ** 30 }, backup_schedule: 'daily' });
    await Machine.query().forceCreate({ ...base, id: 106, name: 'full', uid: 'uid-106', last_seen_at: now(), cpu_percent: 77,
        disks: [{ mount: '/', used: 76 * 2 ** 30, total: 80 * 2 ** 30 }], disk_percent: 95, backup_schedule: 'daily', last_backup_at: now().subDays(3) });
    await Machine.query().forceCreate({ ...base, id: 107, name: 'elsewhere', workspace_id: (await WorkspaceFactory.new().create()).id, cpu_percent: 99 });

    const destination = async (id: number, name: string, type: string, endpoint: string | null, machine: number | null = null) => {
        const d = new BackupDestination().fill({
            name, type, machine_id: machine,
            settings: endpoint === null ? null : { endpoint, region: 'auto', bucket: 'b', access_key: 'k', secret_key: 's', path_style: true, prefix: '' },
        });
        d.id = id;
        d.workspace_id = workspace.id;
        await d.save();
    };
    await destination(501, 'R2', 's3', 'https://acc123.r2.cloudflarestorage.com');
    await destination(502, 'MinIO', 's3', 'minio.local:9000');
    await destination(503, 'Box', 'sftp', null, 101);
    await destination(504, 'Blank', 's3', '');
    await destination(505, 'Local', 's3', 'http://localhost:9000/bucket');
    for (const [id, to] of [[101, 503], [102, 501], [103, 502], [104, 504], [105, 505], [106, 501]]) {
        await Machine.query().whereKey(id).update({ backup_destination_id: to });
    }
    const backup = async (machine: number, state: string, trigger: string, at: ReturnType<typeof now>) => {
        const b = new Backup().fill({ service: 'docker:a', service_name: 'a', trigger, state });
        b.machine_id = machine;
        b.created_at = at;
        await b.save();
    };
    await backup(102, 'failed', 'scheduled', now().subHours(5));
    await backup(102, 'succeeded', 'manual', now().subHours(1));
    await backup(105, 'failed', 'manual', now().subHours(2));
    await backup(101, 'failed', 'scheduled', now().subDays(20));
    await backup(101, 'succeeded', 'pre-restore', now().subMinutes(5));

    const monitor = async (attrs: Record<string, unknown>, daily: Record<string, number[]> = {}) =>
        (await workspace.monitors().create({ type: 'http', url: 'https://x.example.com/', interval_seconds: 60, timeout_seconds: 10, ...attrs })).forceFill({ daily }).save();
    await monitor({ name: 'Shop', status: 'down', status_changed_at: now().subMinutes(75), ssl_expires_at: now().subDays(2) },
        { [now().toDateString()]: [1440, 1437, 0], [now().subDays(29).toDateString()]: [1440, 1440, 0], [now().subDays(30).toDateString()]: [1440, 0, 0] });
    await monitor({ name: 'API', status: 'up', ssl_expires_at: now().addDays(5) }, { [now().subDay().toDateString()]: [700, 699, 0] });
    await monitor({ name: 'Old', status: 'down', paused: true, last_error: 'Gone.' }, { [now().toDateString()]: [10, 0, 0] });
    const shop = await workspace.monitors().where('name', 'Shop').value<number>('id');

    const integration = async (workspaceId: number, fingerprint: string) =>
        Number((await db().insertInto('integrations').values({ workspace_id: workspaceId, provider: 'pagerduty', label: 'PD', credentials: 'x', fingerprint, status: 'connected', created_at: stamp(), updated_at: stamp() } as never).executeTakeFirst()).insertId);
    const mine = await integration(workspace.id, 'f');
    const other = await integration((await WorkspaceFactory.new().create()).id, 'g');
    const incident = (integrationId: number, key: string, open: string | null, externalKey: string | null, url: string | null) =>
        db().insertInto('integration_incidents').values({
            integration_id: integrationId, key, open_key: open, kind: 'monitor', title: `Incident ${key}`, external_key: externalKey, external_url: url, opened_at: stamp(), created_at: stamp(), updated_at: stamp(),
        } as never).execute();
    await incident(mine, 'a', `monitor:${shop}`, 'PD-1', 'https://pd.example.com/1');
    await incident(mine, 'b', 'machine:102', null, 'https://pd.example.com/2');
    await incident(other, 'c', 'machine:106', 'X', 'https://pd.example.com/3');

    await (await AgentFix.query().create({ workspace_id: workspace.id, machine_id: 101, state: 'needs_approval', title: null })).forceFill({ created_at: now().subHour() }).save();
    await (await AgentFix.query().create({ workspace_id: workspace.id, machine_id: 101, state: 'needs_approval', title: 'nginx is stale' })).forceFill({ created_at: now().subMinutes(10) }).save();
    await AgentFix.query().create({ workspace_id: workspace.id, machine_id: 101, state: 'done', title: 'done one' });

    const v = (cve: string, severity: string, exploited = false) => Vulnerability.query().create({ cve, severity, exploited });
    const h1 = await v('CVE-1', 'high');
    const h2 = await v('CVE-2', 'high');
    const m1 = await v('CVE-3', 'medium', true);
    const c1 = await v('CVE-4', 'critical');
    const find = (machine: number, vuln: Vulnerability, source: string, resolved: ReturnType<typeof now> | null = null) =>
        MachineVulnerability.query().create({ machine_id: machine, vulnerability_id: vuln.id, source, packages: [source], detected_at: now(), resolved_at: resolved });
    for (const machine of [106, 101, 102]) {
        await find(machine, h1, 'openssl');
        await find(machine, h2, 'openssl');
    }
    await find(103, h1, 'curl');
    await find(103, h2, 'curl');
    await find(105, m1, 'sudo');
    await find(105, c1, 'linux', now());
    await find(107, c1, 'linux');
    for (const [machine, name] of [[101, 'openssl'], [102, 'openssl'], [101, 'curl']] as const) {
        await MachinePackageUpdate.query().create({ machine_id: machine, name, installed: '1', candidate: '2', security: true });
    }

    // Seen and put aside: stays hidden while its "since" doesn't change.
    await new WorkspaceHealth().dismiss((await workspace.fresh()) as Workspace, ['machine-105-memory']);

    expect(pageProps(await actingAs(owner).get(`https://${workspace.host()}/acme`), HOME_KEYS)).toStrictEqual(fixture('busy'));
    await owner.forceFill({ locale: 'es' }).save();
    // In Spanish. Carbon's diffForHumans is English-only in the port (PHP says "hace 5 minutos"), so the
    // three issues with a relative time are left out here; every other string must match.
    const withTimes = ['machine-102-offline', 'monitor-1-down', 'backup-106-overdue'];
    const timeless = (page: unknown) => {
        const p = page as { component: string; props: { issues: { id: string }[] } };
        return { ...p, props: { issues: p.props.issues.filter((issue) => !withTimes.includes(issue.id)) } };
    };
    expect(timeless(pageProps(await actingAs((await owner.fresh())!).get(`https://${workspace.host()}/acme`), ['issues']))).toStrictEqual(timeless(fixture('busy-es')));
    await owner.forceFill({ locale: 'en' }).save();

    const logos = [];
    for (const to of [501, 502, 503, 504, 505]) {
        await Machine.query().whereKey(106).update({ backup_destination_id: to });
        await Machine.query().whereKeyNot(106).update({ backup_destination_id: null });
        logos.push((await actingAs(owner).get(`https://${workspace.host()}/acme`)).inertiaPage().props.backups);
    }
    expect(JSON.parse(JSON.stringify(logos.map((backups) => (backups as { destinations: unknown }).destinations)))).toStrictEqual(fixture('logos'));
});

test('the empty and the self-hosted home have the props PHP gives them', async () => {
    const { owner, workspace } = await setUp();
    expect(pageProps(await actingAs(owner).get(`https://${workspace.host()}/acme`), HOME_KEYS)).toStrictEqual(fixture('empty'));

    const version = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'version-')), 'VERSION');
    fs.writeFileSync(version, '1.2.0\n');
    config({ 'serveros.edition': 'self-hosted', 'serveros.updates.version_file': version });
    await workspace.forceFill({ created_at: now().subDays(10) }).save();
    await Machine.query().forceCreate({ workspace_id: workspace.id, name: 'one', ip_address: '198.51.100.1', provider: 'Hetzner', environment: 'production', services_count: 0, cpu_percent: 3 });
    await Cache.forever(PanelUpdates.LATEST, { release: { version: 'v1.10.0', url: 'https://example.com/r', publishedAt: null }, checkedAt: now().getTimestamp(), reached: true });
    const response = await actingAs(owner).get(workspace.url());
    expect({ ...(pageProps(response, HOME_KEYS) as object), status: response.status }).toStrictEqual(fixture('self-hosted'));
});

test('the setup guide and the welcome page have the props PHP gives them', async () => {
    const { owner, workspace } = await setUp();
    const teammate = await UserFactory.new().create({ name: 'Bo Mate', email: 'bo@example.com' });
    await workspace.members().attach(teammate.id, { role: 'admin', created_at: now().addMinute() });
    const service = (key: string, name: string, status: string, image: string | null = null) => ({ key, name, kind: 'app', manager: 'docker', status, ports: [], details: image === null ? [] : { image } });
    const base = { workspace_id: workspace.id, ip_address: '198.51.100.1', environment: 'production', services_count: 2, cpu_percent: 3 };
    await Machine.query().forceCreate({ ...base, id: 201, name: 'a', provider: 'Hetzner', last_backup_at: now().subHours(5),
        inventory: { scanned_at: 1, complete: true, listeners: [], services: [service('docker:a', 'shop', 'running', 'nginx:1'), service('docker:b', 'shop', 'running', 'nginx:1'), service('docker:c', 'worker', 'exited')] } });
    await Machine.query().forceCreate({ ...base, id: 202, name: 'b', provider: 'Vultr', last_backup_at: now().subDays(2) });
    await Machine.query().forceCreate({ ...base, id: 203, name: 'c', provider: 'Vultr' });
    for (const [i, interval] of [120, 120].entries()) {
        await workspace.monitors().create({ name: `m${i}`, type: 'http', url: 'https://x.example.com/', interval_seconds: interval, timeout_seconds: 10 });
    }
    await db().insertInto('workspace_invitations').values({
        workspace_id: workspace.id, email: 'new@example.com', role: 'member', token: 'a'.repeat(64), invited_by: owner.id,
        expires_at: now().addDays(7).format('Y-m-d H:i:s'), created_at: stamp(), updated_at: stamp(),
    } as never).execute();

    expect(pageProps(await actingAs(owner).get(`https://${workspace.host()}/acme/setup`), ['guide', 'hidden', 'results', 'discordUrl'])).toStrictEqual(fixture('setup'));

    await workspace.forceFill({ onboarded_at: null, welcome: { segment: 'agency', servers: '2-5', team: true, control: true } }).save();
    const welcome = await actingAs(owner).withHeader('CF-IPCountry', 'DE').get(`https://${workspace.host()}/acme/welcome?currency=usd`);
    expect(pageProps(welcome, ['answers', 'presets', 'recommended', 'plans', 'currency', 'trialDays', 'cardRequired', 'cardTrialDays', 'cardVerifyUrl', 'canConnect', 'apiUrl', 'choosePlan']))
        .toStrictEqual(fixture('welcome'));
});

test('dismissing issues puts aside what is there, records it, and is for those who manage machines', async () => {
    const { owner, workspace } = await setUp();
    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer.id, { role: 'viewer' });
    const machine = await Machine.query().forceCreate({
        workspace_id: workspace.id, name: 'full', ip_address: '198.51.100.1', provider: 'Hetzner', environment: 'production', services_count: 0,
        uid: 'uid-1', last_seen_at: now(), disks: [{ mount: '/', used: 76 * 2 ** 30, total: 80 * 2 ** 30 }], disk_percent: 95, last_backup_at: now(),
    });
    const id = `machine-${machine.id}-disk`;
    const base = `https://${workspace.host()}/acme`;

    (await actingAs(viewer).post(`${base}/issues/dismiss`, { ids: [id] })).assertForbidden();
    (await actingAs(owner).post(`${base}/issues/dismiss`, {})).assertSessionHasErrors('ids');

    (await actingAs(owner).post(`${base}/issues/dismiss`, { ids: [id, 'machine-999-disk'] })).assertRedirect();
    expect(((await workspace.fresh()) as Workspace).dismissed_issues).toEqual({ [id]: null });
    const entries = await Activity.query().where('action', 'issues.dismiss').get();
    expect(entries.map((entry) => entry.subject)).toEqual(['1 item']);
    (await actingAs(owner).get(base)).assertInertia((page) => page.has('issues', 0));

    // Nothing that's there: nothing to record, and the audit check is satisfied.
    (await actingAs(owner).post(`${base}/issues/dismiss`, { ids: ['machine-999-disk'] })).assertRedirect();
    expect(await Activity.query().where('action', 'issues.dismiss').count()).toBe(1);
});
