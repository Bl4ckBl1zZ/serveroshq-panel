/** A sample of the ported model methods and scopes, against the PHP behaviour. */
import { describe, expect, it } from 'vitest';
import { travelTo } from '@/server/laravel/clock';
import { Storage } from '@/server/storage';
import { Activity, DaemonJob, McpToken, Project, ServiceSample, StatusPage, Tag, User, Workspace } from '@/server/models';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';

describe('model methods', () => {
    it('tells when a machine is online and reporting', async () => {
        travelTo('2026-12-03 10:00:00');
        const machine = await MachineFactory.new().make({ uid: 'abc', last_seen_at: '2026-12-03 09:59:30' });
        expect(machine.isOnline()).toBe(true);
        machine.last_seen_at = '2026-12-03 09:58:00' as never;
        expect(machine.isOnline()).toBe(false);
        expect(machine.isReporting()).toBe(false);
        expect(machine.serviceStatsNow()).toEqual({});
        machine.uid = null;
        expect(machine.isReporting()).toBe(true);
        machine.maintenance_until = '2026-12-03 11:00:00' as never;
        expect(machine.inMaintenance()).toBe(true);
    });

    it('marks a daemon job stale after ten quiet minutes, deploys after their timeout', async () => {
        travelTo('2026-12-03 10:00:00');
        const job = new DaemonJob({ kind: 'service_action', state: 'running', updated_at: '2026-12-03 09:49:00' });
        expect(job.isStale()).toBe(true);
        const deploy = new DaemonJob({ kind: 'deploy', state: 'running', updated_at: '2026-12-03 09:49:00', command: { timeout_secs: 3600 } });
        expect(deploy.timeoutSecs()).toBe(3600);
        expect(deploy.isStale()).toBe(false);
        expect(deploy.isRetryable()).toBe(true);
        deploy.setAttribute('then', { kind: 'service_action', job: {}, service: null });
        expect(deploy.attr<{ kind: string }>('then').kind).toBe('service_action');
        expect(new DaemonJob({ state: 'cancelled', error: { phase: 'panel', message: DaemonJob.STOPPED } }).stoppedWaiting()).toBe(true);
    });

    it('reads scopes from tag names and network prefixes from project ids', () => {
        expect(Tag.scopeOf('team:infra')).toBe('team');
        expect(Tag.scopeOf(':infra')).toBeNull();
        expect(Tag.scopeOf('infra')).toBeNull();
        const project = new Project({});
        project.forceFill({ id: 300, uid: 'abcdefghij' });
        expect(project.prefix()).toBe('10.65.44');
        expect(project.cidr()).toBe('10.65.44.0/24');
        expect(project.interface()).toBe('sosabcdefghij');
    });

    it('runs local scopes', async () => {
        const workspace = await WorkspaceFactory.new().create();
        const user = (await workspace.related<User>('owner'))!;
        await Activity.forceCreate({ workspace_id: workspace.id, action: 'a', user_id: user.id });
        await Activity.forceCreate({ workspace_id: workspace.id, action: 'b' });
        expect(await Activity.query().scope('byPeople').pluck('action')).toEqual(['a']);
        expect(await Activity.query().scope('bySystem').pluck('action')).toEqual(['b']);
        const [token] = await McpToken.issueKey(workspace, user, 'x', []);
        await token.revoke();
        expect(await McpToken.query().scope('active').count()).toBe(0);
    });

    it('verifies email and signs a user out everywhere', async () => {
        const user = await UserFactory.new().unverified().create();
        expect(user.hasVerifiedEmail()).toBe(false);
        await user.markEmailAsVerified();
        expect((await User.findOrFail(user.id)).hasVerifiedEmail()).toBe(true);
        const before = user.remember_token;
        await user.signOutEverywhere();
        expect(user.remember_token).toHaveLength(60);
        expect(user.remember_token).not.toBe(before);
        expect(user.getPasskeyUserHandle()).toHaveLength(32);
    });

    it('finds the workspace a user joined first', async () => {
        const user = await UserFactory.new().create();
        const first = await WorkspaceFactory.new().create({ owner_id: user.id });
        await WorkspaceFactory.new().create({ owner_id: user.id });
        expect((await user.defaultWorkspace())!.id).toBe(first.id);
        expect(await Workspace.count()).toBe(2);
    });
});

describe('service samples', () => {
    it('allows one reading per machine every 15 seconds', async () => {
        const machine = await MachineFactory.new().create();
        expect(await ServiceSample.due(machine)).toBe(true);
        expect(await ServiceSample.due(machine)).toBe(false);
    });

    it('prunes old readings and thins older than an hour to one per service per minute', async () => {
        travelTo('2026-12-03 12:00:00');
        const now = Math.floor(Date.UTC(2026, 11, 3, 12) / 1000);
        const machine = await MachineFactory.new().create();
        const add = (ts: number, service = 'web') => ServiceSample.create({ machine_id: machine.id, service, ts });
        await add(now - 90_000); // older than a day
        const minute = Math.floor((now - 7200) / 60) * 60; // two hours ago
        await add(minute + 1);
        await add(minute + 20);
        await add(minute + 40);
        await add(minute + 5, 'db');
        await add(now - 60); // recent: kept as is
        await add(now - 50);
        expect(await ServiceSample.prune()).toBe(3);
        expect((await ServiceSample.query().orderBy('ts').pluck<number>('ts')).map((ts) => ts - now)).toEqual([minute + 1 - now, minute + 5 - now, -60, -50]);
    });
});

describe('status page branding', () => {
    it('removes an uploaded image', async () => {
        const disk = Storage.fake('public');
        await disk.put('status-pages/i.png', 'png');
        const machine = await MachineFactory.new().create();
        const page = await StatusPage.forceCreate({ machine_id: machine.id, slug: 'web', icon_path: 'status-pages/i.png' });
        expect(await page.removeBrandingImage('favicon')).toBe(false);
        expect(await page.removeBrandingImage('icon')).toBe(true);
        expect(page.icon_path).toBeNull();
        disk.assertMissing('status-pages/i.png');
    });
});
