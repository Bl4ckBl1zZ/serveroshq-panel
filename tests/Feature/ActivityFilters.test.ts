/** tests/Feature/ActivityFiltersTest.php */
import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { artisan } from '@/server/console/kernel';
import { Plan } from '@/server/enums/Plan';
import { now } from '@/server/laravel/clock';
import { Activity } from '@/server/models/Activity';
import { ImpersonationSession } from '@/server/models/ImpersonationSession';
import { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { ActivityGroups } from '@/server/support/Activity/ActivityGroups';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, get, mcpCall, mcpKey, travelTo } from '@tests/harness';

const CHROME_MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';

const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;

function logged(workspace: Workspace, action: string, attributes: Record<string, unknown> = {}): Promise<Activity> {
    return Activity.query().create({ workspace_id: workspace.id, action, ...attributes });
}

async function loggedBySupport(workspace: Workspace, action: string, attributes: Record<string, unknown> = {}): Promise<Activity> {
    const boss = await UserFactory.new().create({ name: 'Boss', email: 'boss@serveros.com' });
    const owner = await ownerOf(workspace);
    const session = await ImpersonationSession.query().create({
        admin_id: boss.id,
        user_id: workspace.owner_id,
        admin_name: 'Boss',
        admin_email: 'boss@serveros.com',
        user_name: owner.name,
        user_email: owner.email,
        reason: 'Helping',
        started_at: now(),
        last_seen_at: now(),
    });

    return logged(workspace, action, { impersonation_session_id: session.id, ...attributes });
}

function query(values: Record<string, string>): string {
    const entries = Object.entries(values);
    return entries.length === 0 ? '' : '?' + new URLSearchParams(values).toString();
}

async function shownActions(workspace: Workspace, values: Record<string, string> = {}, as: User | null = null): Promise<string[]> {
    const response = (await actingAs(as ?? (await ownerOf(workspace))).get(workspace.url('/activity') + query(values))).assertOk();
    return (response.inertiaProps('entries') as { action: string }[]).map((e) => e.action);
}

test('Activity filters by person, including people who left and accounts that are gone', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    await owner.forceFill({ name: 'Ada' }).save();
    const grace = await UserFactory.new().create({ name: 'Grace' });
    const bob = await UserFactory.new().create({ name: 'Bob' });
    await workspace.members().attach(grace, { role: 'admin' });

    await logged(workspace, 'service.restart', { user_id: workspace.owner_id, actor_name: 'Ada' });
    await logged(workspace, 'service.stop', { user_id: grace.id, actor_name: 'Grace' });
    await logged(workspace, 'monitor.add', { user_id: bob.id, actor_name: 'Bob' });
    await logged(workspace, 'workflow.add', { actor_name: 'Zed', actor_email: 'zed@example.com' });
    await loggedBySupport(workspace, 'console.unlock');
    await logged(workspace, 'machine.offline');

    const people = (await actingAs(owner).get(workspace.url('/activity'))).inertiaProps('people') as { name: string; left: boolean; value: string }[];

    expect(people.map((p) => p.name)).toEqual(['Ada', 'Grace', 'Bob', 'Zed']);
    expect(people.map((p) => p.left)).toEqual([false, false, true, true]);
    expect(people[3].value.startsWith('gone-')).toBe(true);
    expect(JSON.stringify(people)).not.toContain('zed@example.com');
    expect(await shownActions(workspace, { person: String(grace.id) })).toEqual(['service.stop']);
    expect(await shownActions(workspace, { person: String(bob.id) })).toEqual(['monitor.add']);
    expect(await shownActions(workspace, { person: people[3].value })).toEqual(['workflow.add']);
    expect(await shownActions(workspace, { who: 'support' })).toEqual(['console.unlock']);
    expect(await shownActions(workspace, { who: 'system' })).toEqual(['machine.offline']);
    expect(await shownActions(workspace, { who: 'people' })).toHaveLength(5);

    (await get(workspace.url('/activity') + '?person=' + (await UserFactory.new().create()).id)).assertSessionHasErrors('person');
});

test('Activity filters by kind of action and by day in the reader’s time zone', async () => {
    const workspace = await WorkspaceFactory.new().create();
    travelTo('2026-05-10 01:00:00');

    await logged(workspace, 'service.deploy', { created_at: '2026-05-09 23:30:00' });
    await logged(workspace, 'service.restart', { created_at: '2026-05-08 12:00:00' });
    await logged(workspace, 'backup_destination.add', { created_at: '2026-05-08 12:00:00' });
    await logged(workspace, 'plan.changed', { created_at: '2026-04-01 12:00:00' });

    expect(await shownActions(workspace, { group: 'deploys' })).toEqual(['service.deploy']);
    expect(await shownActions(workspace, { group: 'services' })).toEqual(['service.restart']);
    expect(await shownActions(workspace, { group: 'backups' })).toEqual(['backup_destination.add']);
    expect(await shownActions(workspace, { group: 'workspace' })).toEqual(['plan.changed']);
    expect(await shownActions(workspace, { when: 'today', tz: 'Europe/Berlin' })).toEqual(['service.deploy']);
    expect(await shownActions(workspace, { when: 'today', tz: 'UTC' })).toEqual([]);
    expect(await shownActions(workspace, { when: '7d' })).toEqual(['backup_destination.add', 'service.restart', 'service.deploy']);
    expect(await shownActions(workspace, { from: '2026-05-08', to: '2026-05-08' })).toEqual(['backup_destination.add', 'service.restart']);
    expect(await shownActions(workspace, { to: '2026-04-30' })).toEqual(['plan.changed']);

    (await get(workspace.url('/activity') + '?from=2026-05-08&to=2026-05-01')).assertSessionHasErrors('to');
});

/** Every action the PHP app recorded (File::allFiles(app_path())) and ActivityLine.php's lines, frozen by port/scripts/freeze-laravel-fixtures.mjs. */
const php = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../fixtures/laravel-source/activity_actions.json'), 'utf8')) as { actions: string[]; lines: string[] };

/** Every TypeScript file of the server, where the app records actions now. */
function tsFiles(dir: string): string[] {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = path.join(dir, entry.name);
        return entry.isDirectory() ? tsFiles(full) : /\.tsx?$/.test(entry.name) ? [full] : [];
    });
}

test('every action the app records is in a group', () => {
    const server = path.resolve(__dirname, '../../src/server');
    const ported = tsFiles(server).flatMap((file) =>
        [...fs.readFileSync(file, 'utf8').matchAll(/(?:Activity\.(?:record|system)\([^,]+,|\.record\()\s*'([a-z_]+\.[a-z_.]+)'/g)].map((m) => m[1]),
    );

    const ungrouped = [...new Set([...php.actions, ...php.lines, ...ported])].filter((a) => ActivityGroups.of(a) === null);
    expect(php.actions).not.toHaveLength(0);
    expect(ported).not.toHaveLength(0);
    expect(ungrouped).toEqual([]);
});

test('owners and admins see where an entry came from, never staff’s own IP or browser', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: 'viewer' });

    await logged(workspace, 'service.restart', { user_id: workspace.owner_id, source: 'web', ip: '203.0.113.4', user_agent: CHROME_MAC, request_id: 'abcdef12-3456' });
    await loggedBySupport(workspace, 'console.unlock', { source: 'web', ip: '198.51.100.9', user_agent: 'StaffBrowser/1.0', request_id: 'feed0000-1111' });

    (await actingAs(owner).get(workspace.url('/activity'))).assertInertia((page) =>
        page
            .where('canExport', true)
            .where('entries.0.user.name', 'ServerOS Support')
            .where('entries.0.origin', { source: 'web', client: null, device: null, ip: null, userAgent: null, requestId: 'feed0000-1111' })
            .where('entries.1.origin.device', 'Chrome on macOS')
            .where('entries.1.origin.ip', '203.0.113.4'),
    );

    const page = await actingAs(viewer).get(workspace.url('/activity'));
    page.assertInertia((p) => p.where('canExport', false).where('entries.0.origin', null).where('entries.1.origin', null));
    expect(page.getContent()).not.toContain('203.0.113.4');
    expect(page.getContent()).not.toContain('198.51.100.9');

    const csv = (await actingAs(owner).get(workspace.url('/activity/export'))).getContent();
    expect(csv).toContain('203.0.113.4');
    expect(csv).toContain(CHROME_MAC);
    expect(csv).toContain('abcdef12-3456');
    expect(csv).toContain('"ServerOS Support",,yes,web,,console.unlock');
    expect(csv).not.toContain('198.51.100.9');
    expect(csv).not.toContain('StaffBrowser');
    expect(csv).not.toContain('Boss');
    expect(csv).not.toContain('boss@serveros.com');
});

test('the export takes the filters on screen, and says so in the log', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    await logged(workspace, 'service.restart', { user_id: workspace.owner_id });
    await logged(workspace, 'backup.run', { user_id: workspace.owner_id });

    const csv = (await actingAs(owner).get(workspace.url('/activity/export?group=backups&tz=Europe/Berlin'))).getContent();
    expect(csv).toContain('backup.run');
    expect(csv).not.toContain('service.restart');

    (await get(workspace.url('/activity?group=security'))).assertInertia((page) =>
        page.where('entries.0.action', 'activity.export').where('entries.0.verb', 'exported the activity log').where('entries.0.after', 'with filters'),
    );

    (await get(workspace.url('/activity/export'))).getContent();
    expect((await Activity.query().where('action', 'activity.export').latest('id').first())!.meta).toBeNull();
});

test('activity is kept as long as the workspace’s plan says', async () => {
    expect(Plan.activityRetentionDays(Plan.Essential)).toBe(90);
    expect(Plan.activityRetentionDays(Plan.Pro)).toBe(180);
    expect(Plan.activityRetentionDays(Plan.Business)).toBe(365);

    const trial = await WorkspaceFactory.new().create();
    const pro = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const business = await WorkspaceFactory.new().onPlan(Plan.Business).create();
    for (const workspace of [trial, pro, business]) {
        for (const days of [30, 100, 200, 400]) {
            await logged(workspace, 'machine.offline', { subject: `${days}`, created_at: now().subDays(days) });
        }
    }

    await artisan('logs:prune').assertSuccessful();

    const kept = async (w: Workspace) => (await Activity.query().where('workspace_id', w.id).orderBy('id').pluck('subject')) as string[];
    expect(await kept(trial)).toEqual(['30']);
    expect(await kept(pro)).toEqual(['30', '100']);
    expect(await kept(business)).toEqual(['30', '100', '200']);

    (await actingAs(await ownerOf(business)).get(business.url() + '/activity')).assertInertia((page) => page.where('keepDays', 365));
    expect(((await mcpCall(pro, await mcpKey(pro), 'get_activity')).data as { keepDays: number }).keepDays).toBe(180);
});

test('get_activity finds ServerOS Support, kinds of action, and people whose account is gone', async () => {
    const workspace = await WorkspaceFactory.new().create();
    await logged(workspace, 'service.deploy', { user_id: workspace.owner_id, source: 'web' });
    await logged(workspace, 'service.restart', { user_id: workspace.owner_id });
    await logged(workspace, 'workflow.add', { actor_name: 'Zed', actor_email: 'zed@example.com' });
    await loggedBySupport(workspace, 'console.unlock');

    const key = await mcpKey(workspace);
    const entries = async (args: Record<string, unknown>) => ((await mcpCall(workspace, key, 'get_activity', args)).data as { entries: Record<string, unknown>[] }).entries;
    const actions = async (args: Record<string, unknown>) => (await entries(args)).map((entry) => entry.action);

    const support = await entries({ who: 'support' });
    expect(support.map((entry) => entry.action)).toEqual(['console.unlock']);
    expect(support[0].who).toEqual({ id: null, name: 'ServerOS Support', support: true });
    expect(JSON.stringify(support)).not.toContain('Boss');
    expect(await actions({ group: 'deploys' })).toEqual(['service.deploy']);
    expect((await entries({ group: 'deploys' }))[0].source).toBe('web');
    expect(await actions({ group: 'services' })).toEqual(['service.restart']);
    expect(await actions({ person: 'ZED@example.com' })).toEqual(['workflow.add']);
    expect(await actions({ person: 'zed' })).toEqual(['workflow.add']);
    expect((await mcpCall(workspace, key, 'get_activity', { person: 'Nobody' })).error).toBe(true);
});

test('Activity search finds words from what happened, who did it and the machine', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const grace = await UserFactory.new().create({ name: 'Grace' });
    const machine = await MachineFactory.new().for(workspace).create({ name: 'db-1' });

    await logged(workspace, 'service.restart', { subject: 'shop' });
    await logged(workspace, 'service.stop', { subject: 'queue', user_id: grace.id, actor_name: 'Grace' });
    await logged(workspace, 'backup.run', { subject: 'postgres', machine_id: machine.id });
    await logged(workspace, 'monitor.add', { subject: 'Docs' });

    expect(await shownActions(workspace, { q: 'restarted' })).toEqual(['service.restart']);
    expect(await shownActions(workspace, { q: 'stopped' })).toEqual(['service.stop']);
    expect(await shownActions(workspace, { q: 'grace' })).toEqual(['service.stop']);
    expect(await shownActions(workspace, { q: 'db-1' })).toEqual(['backup.run']);
    expect(await shownActions(workspace, { q: 'docs' })).toEqual(['monitor.add']);
    expect(await shownActions(workspace, { q: 'nothing here' })).toEqual([]);

    (await actingAs(await ownerOf(workspace)).get(workspace.url('/activity?q=docs'))).assertInertia((page) => page.where('filters.q', 'docs'));
});

test('Activity says where each entry came from, naming the workflow that did it', async () => {
    const workspace = await WorkspaceFactory.new().create();

    await logged(workspace, 'service.restart', { subject: 'api', source: 'workflow', meta: { via: 'workflow', workflow: 'Restart on outage' } });
    await logged(workspace, 'updates.rollout', { user_id: workspace.owner_id, source: 'mcp', meta: { via: 'mcp', client: 'Claude', machines: 3 } });
    await loggedBySupport(workspace, 'machine.reboot');

    (await actingAs(await ownerOf(workspace)).get(workspace.url('/activity'))).assertInertia((page) =>
        page
            .where('entries.0.via', { source: 'support', client: null, workflow: null })
            .where('entries.1.via', { source: 'mcp', client: 'Claude', workflow: null })
            .where('entries.2.via', { source: 'workflow', client: null, workflow: 'Restart on outage' })
            .where('entries.2.user', null),
    );
});
