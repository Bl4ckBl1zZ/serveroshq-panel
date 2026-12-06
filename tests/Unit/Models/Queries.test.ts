/**
 * The model methods that run their own SQL, against the migrated database.
 * Expectations come from the PHP feature tests where those exist
 * (tests/Feature/SiteTrafficTest.php, DaemonReleaseTest.php).
 */
import { describe, expect, it } from 'vitest';
import { db } from '@/server/db';
import { Carbon } from '@/server/laravel/carbon';
import { now, travelTo } from '@/server/laravel/clock';
import { Plan } from '@/server/enums';
import {
    AccountEvent,
    Activity,
    DaemonRelease,
    ImpersonationSession,
    ImpersonationView,
    MachineSample,
    ServiceGroup,
    TrafficRollup,
    User,
    Vulnerability,
    WorkspaceJoinRequest,
    type Machine,
} from '@/server/models';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';

const minuteAgo = (minutes: number) => Math.trunc(now().getTimestamp() / 60) * 60 - minutes * 60;

function rollupOf(site: string, minute: number, overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
        site,
        minute,
        requests: 120,
        status_2xx: 100,
        status_3xx: 10,
        status_4xx: 8,
        status_5xx: 2,
        bytes: 123456,
        p50_ms: 12.5,
        p95_ms: 80.0,
        visitors: 30,
        paths: [
            ['/', 50],
            ['/pricing', 20],
        ],
        referrers: [
            ['google.com', 5],
            ['news.ycombinator.com', 2],
        ],
        ...overrides,
    };
}

async function trafficMachine(): Promise<Machine> {
    travelTo(Carbon.parse('2026-11-20 12:30:20'));
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    return MachineFactory.new().for(workspace).create({ name: 'web-1' });
}

describe('TrafficRollup', () => {
    it('stores each site’s minutes in one go, and a minute sent again replaces it', async () => {
        const machine = await trafficMachine();
        await TrafficRollup.ingest(machine, [rollupOf('shop', minuteAgo(2)), rollupOf('shop', minuteAgo(1)), rollupOf('blog', minuteAgo(1))]);
        await TrafficRollup.ingest(machine, [rollupOf('shop', minuteAgo(1), { requests: 7, status_2xx: 7, status_3xx: 0, status_4xx: 0, status_5xx: 0 })]);
        const rows = await TrafficRollup.query().where('site', 'shop').orderBy('bucket').get();
        expect(rows).toHaveLength(2);
        expect(rows.map((r) => r.requests)).toEqual([120, 7]);
        expect(rows[0].seconds).toBe(60);
        expect(TrafficRollup.decode(rows[0].paths)).toEqual([
            ['/', 50],
            ['/pricing', 20],
        ]);
        expect(TrafficRollup.decode(rows[0].referrers)).toEqual([
            ['google.com', 5],
            ['news.ycombinator.com', 2],
        ]);
        expect(await TrafficRollup.query().where('site', 'blog').count()).toBe(1);
    });

    it('drops or clamps rollups that don’t make sense', async () => {
        const machine = await trafficMachine();
        await TrafficRollup.ingest(machine, [
            rollupOf('shop', minuteAgo(1) + 30),
            rollupOf('shop', minuteAgo(-10)),
            rollupOf('shop', minuteAgo(48 * 60)),
            rollupOf('', minuteAgo(1)),
            'nonsense',
            { site: 'shop', minute: String(minuteAgo(1)) },
            rollupOf('my app!', minuteAgo(3), { requests: -5, p50_ms: null, p95_ms: 'slow', paths: [['/' + 'a'.repeat(900), 3], ['', 9], ['/x', -1], 'bad'], referrers: 'nope' }),
        ]);
        const row = (await TrafficRollup.query().sole())!;
        expect(row.site).toBe('my-app-');
        expect(row.requests).toBe(0);
        expect(row.p50_ms).toBeNull();
        expect(row.p95_ms).toBeNull();
        expect(row.referrers).toBeNull();
        const paths = TrafficRollup.decode(row.paths);
        expect(paths).toHaveLength(1);
        expect(String(paths[0][0])).toHaveLength(500);
    });

    it('rolls minutes into hours, and works a late minute in again instead of adding it twice', async () => {
        const machine = await trafficMachine();
        const hour = Math.trunc(now().getTimestamp() / 3600) * 3600 - 3600;
        await TrafficRollup.ingest(machine, [
            rollupOf('shop', hour, { requests: 100, p95_ms: 100.0, paths: [['/', 60], ['/a', 40]] }),
            rollupOf('shop', hour + 60, { requests: 300, p95_ms: 20.0, paths: [['/a', 200], ['/b', 100]] }),
        ]);
        await TrafficRollup.rollUp();
        const hourly = (await TrafficRollup.query().where('seconds', 3600).sole())!;
        expect(hourly.bucket).toBe(hour);
        expect(hourly.requests).toBe(400);
        expect(hourly.status_5xx).toBe(4);
        expect(hourly.visitors).toBe(60);
        expect(hourly.p95_ms).toBe(40.0);
        expect(TrafficRollup.decode(hourly.paths)).toEqual([
            ['/a', 240],
            ['/b', 100],
            ['/', 60],
        ]);
        expect(await TrafficRollup.query().where('rolled', false).count()).toBe(0);

        await TrafficRollup.ingest(machine, [rollupOf('shop', hour + 120, { requests: 100 })]);
        await TrafficRollup.rollUp();
        await TrafficRollup.rollUp();
        expect((await TrafficRollup.query().where('seconds', 3600).sole())!.requests).toBe(500);
    });

    it('prunes minutes after two days and hours after 90 days', async () => {
        const machine = await trafficMachine();
        const t = now().getTimestamp();
        const row = (bucket: number, seconds: number) => ({ machine_id: machine.id, site: 'shop', bucket, seconds, requests: 1, rolled: true });
        await TrafficRollup.query().insert([
            row(Math.trunc(t / 60) * 60 - 3 * 86400, 60),
            row(Math.trunc(t / 60) * 60 - 3600, 60),
            row(Math.trunc(t / 3600) * 3600 - 91 * 86400, 3600),
            row(Math.trunc(t / 3600) * 3600 - 60 * 86400, 3600),
        ]);
        expect(await TrafficRollup.prune()).toBe(2);
        expect(await TrafficRollup.query().count()).toBe(2);
    });
});

describe('DaemonRelease', () => {
    it('orders versions like semver, prereleases included', () => {
        expect(DaemonRelease.compare('v0.1.0-pre.2', 'v0.1.0-pre.1')).toBe(1);
        expect(DaemonRelease.compare('0.1.0-pre.10', '0.1.0-pre.9')).toBe(1);
        expect(DaemonRelease.compare('v0.1.0', 'v0.1.0-pre.9')).toBe(1);
        expect(DaemonRelease.compare('v0.1.0-pre.1', 'v0.1.0')).toBe(-1);
        expect(DaemonRelease.compare('0.2.0-pre.1', '0.1.9')).toBe(1);
        expect(DaemonRelease.compare('1.0.0-alpha', '1.0.0-beta')).toBe(-1);
        expect(DaemonRelease.compare('v1.0.0', '1.0.0+build')).toBe(0);
    });
});

describe('machine samples', () => {
    it('averages readings per minute and reads the history and month traffic back', async () => {
        travelTo('2026-12-03 10:30:30');
        const machine = await MachineFactory.new().create();
        const ts = now().getTimestamp() - 60;
        await MachineSample.record(machine, [
            { ts, cpu: 10, mem: 100, disk: 50, rx: 1000, tx: 10 },
            { ts: ts + 5, cpu: 30, mem: 300, disk: 40, rx: 500, tx: 5, load: [1, 2, 3], processes: 99 },
            { ts: ts - 40 * 86400, cpu: 99, mem: 1, disk: 1 },
        ]);
        const sample = (await MachineSample.query().sole())!;
        expect(sample.samples).toBe(2);
        expect(sample.cpu).toBe(20);
        expect(sample.cpu_max).toBe(30);
        expect(sample.mem_used).toBe(200);
        expect(sample.disk_percent).toBe(50);
        expect([sample.net_rx, sample.net_tx, sample.processes]).toEqual([1500, 15, 99]);

        const history = await MachineSample.history(machine, 3600);
        expect(history.length).toBeGreaterThan(0);
        const point = history.find((p) => p.ts === Math.trunc(ts / 60) * 60)!;
        expect(point).toMatchObject({ cpu: 20, cpuMax: 30, mem: 200, memMax: 300, disk: 50 });

        expect(await MachineSample.monthTraffic(machine)).toEqual({ received: 1500, sent: 15, since: Carbon.createFromTimestamp(Math.trunc(ts / 60) * 60).toIso8601String() });
    });
});

describe('pruning and bookkeeping', () => {
    it('prunes old account events', async () => {
        travelTo('2026-12-03 10:00:00');
        await AccountEvent.forceCreate({ event: 'signed_in', created_at: now().subDays(AccountEvent.KEEP_DAYS + 1) });
        await AccountEvent.forceCreate({ event: 'signed_in' });
        expect(await AccountEvent.prune()).toBe(1);
        expect(await AccountEvent.count()).toBe(1);
    });

    it('prunes ended view-as sessions nothing points at, and old page views', async () => {
        travelTo('2026-12-03 10:00:00');
        const old = now().subDays(800);
        const make = () => ImpersonationSession.forceCreate({ admin_name: 'Staff', admin_email: 's@example.com', user_name: 'Ada', user_email: 'a@example.com', reason: 'Ticket', started_at: old, last_seen_at: old, ended_at: old });
        await make();
        const cited = await make();
        const workspace = await WorkspaceFactory.new().create();
        await Activity.forceCreate({ workspace_id: workspace.id, action: 'x', impersonation_session_id: cited.id });
        await ImpersonationView.forceCreate({ impersonation_session_id: cited.id, route: 'workspace.home', created_at: old });
        expect(await ImpersonationSession.prune()).toBe(2);
        expect(await ImpersonationSession.query().pluck('id')).toEqual([cited.id]);
    });

    it('moves services between a workspace’s groups', async () => {
        const machine = await MachineFactory.new().create();
        const on = (key: string) => ServiceGroup.serviceRef(machine.id, key);
        const a = await ServiceGroup.put(machine.workspace_id, new ServiceGroup(), 'Web', [on('nginx'), on('php'), on('php')]);
        const b = await ServiceGroup.put(machine.workspace_id, new ServiceGroup(), 'Workers', [on('php'), on('queue')]);
        expect((await ServiceGroup.findOrFail(a.id)).services).toEqual([on('nginx')]);
        expect((await ServiceGroup.findOrFail(b.id)).services).toEqual([on('php'), on('queue')]);
    });

    it('denies pending join requests and keeps a denied one', async () => {
        travelTo('2026-12-03 10:00:00');
        const workspace = await WorkspaceFactory.new().create();
        const owner = (await workspace.related<User>('owner'))!;
        const person = await UserFactory.new().create({ email: 'sam@Example.com' });
        await WorkspaceJoinRequest.forceCreate({ workspace_id: workspace.id, user_id: person.id, state: 'pending', domain: 'example.com' });
        await WorkspaceJoinRequest.blockReturn(workspace, person, owner);
        const rows = await db().selectFrom('workspace_join_requests').select(['state', 'decided_by', 'decided_at']).execute();
        expect(rows).toEqual([{ state: 'denied', decided_by: owner.id, decided_at: '2026-12-03 10:00:00' }]);
        const another = await UserFactory.new().create({ email: 'kim@corp.test' });
        await WorkspaceJoinRequest.blockReturn(workspace, another, null);
        expect((await WorkspaceJoinRequest.query().where('user_id', another.id).sole())!.domain).toBe('corp.test');
    });

    it('merges vulnerability lists without repeats, capped at max', () => {
        expect(Vulnerability.merge(['a', 'b'], ['b', 'c'])).toEqual(['a', 'b', 'c']);
        expect(Vulnerability.merge(null, ['x', 'x'])).toEqual(['x']);
        expect(Vulnerability.merge(['a', 'b', 'c'], ['d'], 2)).toEqual(['a', 'b']);
        expect(Vulnerability.merge(Array.from({ length: 25 }, (_, i) => `p${i}`), ['new'])).toHaveLength(20);
    });
});

describe('subqueries', () => {
    it('whereIn and whereNotIn with a query use the column it selects, like Laravel', async () => {
        const workspace = await WorkspaceFactory.new().create();
        const grace = await UserFactory.new().create({ name: 'Grace' });
        await UserFactory.new().create({ name: 'Ada' });
        await Activity.query().create({ workspace_id: workspace.id, action: 'service.restart', user_id: grace.id });

        const actors = () => Activity.query().where('workspace_id', workspace.id).select('user_id');
        expect(await User.query().whereIn('id', actors()).pluck('name')).toEqual(['Grace']);
        expect(await User.query().whereNotIn('id', actors()).where('name', 'Ada').pluck('name')).toEqual(['Ada']);
        expect(await User.query().where('id', '=', actors()).pluck('name')).toEqual(['Grace']);
    });
});
