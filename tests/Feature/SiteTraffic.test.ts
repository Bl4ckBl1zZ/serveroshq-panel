/** tests/Feature/SiteTrafficTest.php */
import crypto from 'node:crypto';
import { beforeEach, expect, test } from 'vitest';
import { artisan } from '@/server/console/kernel';
import { Plan } from '@/server/enums/Plan';
import { now, travelTo } from '@/server/laravel/clock';
import { Activity } from '@/server/models/Activity';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import { McpToken, Scopes } from '@/server/models/McpToken';
import { TrafficRollup } from '@/server/models/TrafficRollup';
import type { Workspace } from '@/server/models/Workspace';
import { ActivityLine } from '@/server/support/Activity/ActivityLine';
import { SiteTraffic } from '@/server/support/Traffic/SiteTraffic';
import { TrafficSwitch } from '@/server/support/Traffic/TrafficSwitch';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, mcpCall, mcpKey, withHeader, withHeaders, withoutDefer } from '@tests/harness';
import { fakeGateway, ownerOf } from './AppsDeploy.helpers';

type Bag = Record<string, unknown>;

beforeEach(() => {
    fakeGateway();
    withoutDefer();
    travelTo('2026-11-20 12:30:20');
});

async function trafficApp(app = 'shop', domains: string[] = ['shop.example.com'], daemon = '0.1.1-pre.46'): Promise<[Workspace, Machine, string]> {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1' });
    await machine.forceFill({ uid: crypto.randomUUID(), last_seen_at: now(), daemon_version: daemon, proxy: 'caddy' }).save();
    await DaemonJob.query().create({
        id: crypto.randomUUID(),
        machine_id: machine.id,
        user_id: workspace.owner_id,
        kind: 'deploy',
        service: app,
        state: 'succeeded',
        command: { job: { type: 'deploy', service: app, repo: 'https://github.com/acme/shop', commit: '1'.repeat(40), port: 3000, domains } },
    });

    return [workspace, machine, workspace.url()];
}

async function sendEnvelopes(machine: Machine, envelopes: unknown[]): Promise<void> {
    (await withHeaders({ 'X-Gateway-Secret': 'test-gateway-secret' }).postJson(`/api/gateway/machines/${machine.uid}/ingest`, { envelopes })).assertOk();
}

const sendTraffic = (machine: Machine, rollups: unknown[]): Promise<void> => sendEnvelopes(machine, [{ v: 1, kind: 'telemetry', payload: { samples: [], traffic: rollups } }]);

const minuteAgo = (minutes: number): number => Math.floor(now().getTimestamp() / 60) * 60 - minutes * 60;

function rollupOf(site: string, minute: number, overrides: Bag = {}): Bag {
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

const trafficJobs = (machine: Machine): Promise<DaemonJob[]> => DaemonJob.query().where('machine_id', machine.id).where('kind', 'traffic').orderBy('created_at').get();

async function finishTrafficJob(machine: Machine, state: string, result: Bag | null = null, error: Bag | null = null): Promise<void> {
    const jobs = await trafficJobs(machine);
    const payload: Bag = { job_id: jobs[jobs.length - 1].id, state };
    if (result !== null) payload.result = result;
    if (error !== null) payload.error = error;
    await sendEnvelopes(machine, [{ v: 1, kind: 'job_update', payload }]);
}

test('telemetry stores each site’s minutes in one go, and a minute sent again replaces it', async () => {
    const [, machine] = await trafficApp();

    await sendTraffic(machine, [rollupOf('shop', minuteAgo(2)), rollupOf('shop', minuteAgo(1)), rollupOf('blog', minuteAgo(1))]);
    await sendTraffic(machine, [rollupOf('shop', minuteAgo(1), { requests: 7, status_2xx: 7, status_3xx: 0, status_4xx: 0, status_5xx: 0 })]);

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

test('rollups that don’t make sense are dropped or clamped, and older daemons send none', async () => {
    const [, machine] = await trafficApp();

    await sendTraffic(machine, [
        rollupOf('shop', minuteAgo(1) + 30),
        rollupOf('shop', minuteAgo(-10)),
        rollupOf('shop', minuteAgo(48 * 60)),
        rollupOf('', minuteAgo(1)),
        'nonsense',
        { site: 'shop', minute: String(minuteAgo(1)) },
        rollupOf('my app!', minuteAgo(3), { requests: -5, p50_ms: null, p95_ms: 'slow', paths: [['/' + 'a'.repeat(900), 3], ['', 9], ['/x', -1], 'bad'], referrers: 'nope' }),
    ]);
    await sendEnvelopes(machine, [{ v: 1, kind: 'telemetry', payload: { samples: [{ cpu_percent: 5 }] } }]);

    const all = await TrafficRollup.query().get();
    expect(all).toHaveLength(1);
    const row = all[0];
    expect(row.site).toBe('my-app-');
    expect(row.requests).toBe(0);
    expect(row.p50_ms).toBeNull();
    expect(row.p95_ms).toBeNull();
    expect(row.referrers).toBeNull();
    expect(TrafficRollup.decode(row.paths)).toHaveLength(1);
    expect(Buffer.byteLength(TrafficRollup.decode(row.paths)[0][0])).toBe(500);
    expect((await machine.fresh())!.cpu_percent).toBe(5);
});

test('minutes roll into hours: counters add up, response times are weighted by requests and the top lists merge', async () => {
    const [, machine] = await trafficApp();
    const hour = Math.floor(now().getTimestamp() / 3600) * 3600 - 3600;

    await sendTraffic(machine, [
        rollupOf('shop', hour, { requests: 100, p95_ms: 100.0, paths: [['/', 60], ['/a', 40]] }),
        rollupOf('shop', hour + 60, { requests: 300, p95_ms: 20.0, paths: [['/a', 200], ['/b', 100]] }),
    ]);
    await artisan('traffic:roll-up').assertSuccessful();

    const hourlies = await TrafficRollup.query().where('seconds', 3600).get();
    expect(hourlies).toHaveLength(1);
    const hourly = hourlies[0];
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

    // A late minute: the hour is worked out again, not added to twice.
    await sendTraffic(machine, [rollupOf('shop', hour + 120, { requests: 100 })]);
    await TrafficRollup.rollUp();
    await TrafficRollup.rollUp();
    const again = await TrafficRollup.query().where('seconds', 3600).get();
    expect(again).toHaveLength(1);
    expect(again[0].requests).toBe(500);
});

test('minutes go after two days, hours after 90 days, and everything goes with the machine', async () => {
    const [, machine] = await trafficApp();
    const at = now().getTimestamp();
    const row = (bucket: number, seconds: number): Bag => ({ machine_id: machine.id, site: 'shop', bucket, seconds, requests: 1, rolled: true });
    await TrafficRollup.query().insert([
        row(Math.floor(at / 60) * 60 - 3 * 86400, 60),
        row(Math.floor(at / 60) * 60 - 3600, 60),
        row(Math.floor(at / 3600) * 3600 - 91 * 86400, 3600),
        row(Math.floor(at / 3600) * 3600 - 60 * 86400, 3600),
    ]);

    await artisan('logs:prune').assertSuccessful();
    expect(await TrafficRollup.query().count()).toBe(2);

    await machine.delete();
    expect(await TrafficRollup.query().count()).toBe(0);
});

test('the report adds up a range, with points, top pages and referrers', async () => {
    const [, machine] = await trafficApp('my.shop');
    const minute = minuteAgo(5);
    await sendTraffic(machine, [
        rollupOf('my-shop', minute, { requests: 100, status_2xx: 90, status_3xx: 0, status_4xx: 5, status_5xx: 5, p95_ms: 50.0, visitors: 10 }),
        rollupOf('my-shop', minute - 3600, { requests: 300, status_2xx: 300, status_3xx: 0, status_4xx: 0, status_5xx: 0, p95_ms: 10.0, visitors: 20, paths: [['/', 150]] }),
        rollupOf('other', minute, { requests: 999 }),
    ]);

    const report = await SiteTraffic.report(machine, 'my.shop', '24h');
    expect(report.hasData).toBe(true);
    expect(report.step).toBe(900);
    expect(report.series).toHaveLength(96);
    expect(report.series[0].requests).toBeNull();
    expect(report.series[94].requests).toBe(100);
    expect(report.series[95].requests).toBe(0);
    expect(report.summary).toMatchObject({ requests: 400, bytes: 246912, visitors: 30, p95: 20.0, errorRate: 0.0125 });
    expect(report.summary.status).toEqual({ '2xx': 390, '3xx': 0, '4xx': 5, '5xx': 5 });
    expect(report.paths[0]).toEqual({ name: '/', requests: 200, share: 0.5 });
    expect(report.referrers[0].name).toBe('google.com');

    // Longer ranges read the hours.
    expect((await SiteTraffic.report(machine, 'my.shop', '7d')).hasData).toBe(false);
    await TrafficRollup.rollUp();
    const week = await SiteTraffic.report(machine, 'my.shop', '7d');
    expect(week.step).toBe(3600);
    expect(week.summary.requests).toBe(400);
    expect((await SiteTraffic.report(machine, 'my.shop', '30d')).step).toBe(21600);
});

test('the last hour shows one point per minute and counts only the minutes on the chart', async () => {
    const [workspace, machine, base] = await trafficApp();
    await sendTraffic(machine, [
        rollupOf('shop', minuteAgo(60), { paths: [['/old', 120]] }),
        rollupOf('shop', minuteAgo(59)),
        rollupOf('shop', minuteAgo(1)),
        rollupOf('shop', minuteAgo(0)),
        rollupOf('shop', minuteAgo(-1), { paths: [['/future', 120]] }),
    ]);

    const report = (await actingAs(await ownerOf(workspace)).getJson(`${base}/machines/${machine.id}/apps/shop/traffic?range=1h`)).assertOk();
    report.assertJsonPath('range', '1h').assertJsonPath('step', 60).assertJsonPath('summary.requests', 360);
    expect(report.json('series')).toHaveLength(60);
    expect(report.json('series.0')).toMatchObject({ ts: minuteAgo(59), requests: 120 });
    expect(report.json('series.1.requests')).toBe(0);
    expect(report.json('series.58')).toMatchObject({ ts: minuteAgo(1), requests: 120 });
    expect(report.json('series.59')).toMatchObject({ ts: minuteAgo(0), requests: 120 });
    expect(report.json('paths')).toMatchObject([{ name: '/', requests: 150 }, { name: '/pricing', requests: 60 }]);
});

test('the Traffic tab reads its numbers from its own endpoint, for anyone in the workspace', async () => {
    const [workspace, machine, base] = await trafficApp();
    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer.id, { role: 'viewer' });
    await sendTraffic(machine, [rollupOf('shop', minuteAgo(1))]);

    (await actingAs(viewer).getJson(`${base}/machines/${machine.id}/apps/shop/traffic?range=24h`))
        .assertOk()
        .assertJsonPath('collecting', false)
        .assertJsonPath('domain', 'shop.example.com')
        .assertJsonPath('summary.requests', 120);
    (await actingAs(viewer).getJson(`${base}/machines/${machine.id}/apps/nope/traffic`)).assertNotFound();

    const other = await WorkspaceFactory.new().create();
    (await actingAs(await ownerOf(other)).getJson(other.url(`/machines/${machine.id}/apps/shop/traffic`))).assertNotFound();
});

test('the app page and machine settings say whether traffic is counted', async () => {
    const [workspace, machine, base] = await trafficApp('shop', []);
    await machine.forceFill({ inventory: { services: [{ key: 'docker:new', name: 'serveros-shop-bbbbbbbbbbbb', kind: 'app', status: 'running', details: { managed: 'true' } }] } }).save();
    const owner = await ownerOf(workspace);

    (await actingAs(owner).get(`${base}/machines/${machine.id}/services/app:shop/traffic`))
        .assertOk()
        .assertInertia((page) => page.where('app.traffic', { site: 'shop', domain: null, collecting: false, blocked: null }));

    await machine.forceFill({ daemon_version: '0.1.1-pre.40' }).save();
    (await actingAs(owner).get(`${base}/machines/${machine.id}/settings`))
        .assertOk()
        .assertInertia((page) => page.where('traffic.enabled', false).where('traffic.blocked', 'Update the ServerOS daemon on web-1 to v0.1.1-pre.46 or later to count traffic.'));
});

test('turning traffic on sends the machine a job, and its answer is kept', async () => {
    const [workspace, machine, base] = await trafficApp();
    const owner = await ownerOf(workspace);

    const response = (await actingAs(owner).putJson(`${base}/machines/${machine.id}/traffic`, { enabled: true })).assertStatus(202).assertJsonPath('traffic.enabled', true);
    const jobs = await trafficJobs(machine);
    expect(jobs).toHaveLength(1);
    response.assertJsonPath('traffic.changing', jobs[0].id);

    expect((jobs[0].command as Bag).job).toEqual({ type: 'traffic', enabled: true });
    const activity = await Activity.query().where('action', 'machine.traffic').get();
    expect(activity).toHaveLength(1);
    expect((await ActivityLine.describe(activity[0], false)).verb).toBe('started counting site traffic on');

    (await actingAs(owner).putJson(`${base}/machines/${machine.id}/traffic`, { enabled: false }))
        .assertStatus(409)
        .assertJsonPath('error', 'The last change is still being applied. Try again in a moment.');

    await finishTrafficJob(machine, 'succeeded', { enabled: true, sites: 3 });
    expect(await TrafficSwitch.props((await machine.fresh())!)).toMatchObject({ enabled: true, sites: 3, changing: null, error: null });
    expect((await SiteTraffic.state((await machine.fresh())!, 'shop', ['shop.example.com'])).collecting).toBe(true);
});

test('a change the machine refuses goes back, and says why', async () => {
    const [workspace, machine, base] = await trafficApp();

    (await actingAs(await ownerOf(workspace)).putJson(`${base}/machines/${machine.id}/traffic`, { enabled: true })).assertStatus(202);
    await finishTrafficJob(machine, 'failed', null, { message: 'Couldn’t read the Caddy access log.' });

    expect(await TrafficSwitch.props((await machine.fresh())!)).toMatchObject({ enabled: false, error: 'Couldn’t read the Caddy access log.' });
});

test('traffic can’t be turned on with an old daemon, without a proxy, or by a viewer', async () => {
    const [workspace, machine, base] = await trafficApp('shop', ['shop.example.com'], '0.1.1-pre.45');
    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer.id, { role: 'viewer' });
    const owner = await ownerOf(workspace);

    (await actingAs(owner).putJson(`${base}/machines/${machine.id}/traffic`, { enabled: true }))
        .assertStatus(409)
        .assertJsonPath('error', 'Update the ServerOS daemon on web-1 to v0.1.1-pre.46 or later to count traffic.');

    await machine.forceFill({ daemon_version: '0.1.1-pre.46', proxy: 'none' }).save();
    (await actingAs(owner).putJson(`${base}/machines/${machine.id}/traffic`, { enabled: true }))
        .assertStatus(409)
        .assertJsonPath('error', 'No proxy serves sites on web-1, so there are no visits to count.');

    await machine.forceFill({ proxy: 'traefik' }).save();
    (await actingAs(viewer).putJson(`${base}/machines/${machine.id}/traffic`, { enabled: true })).assertForbidden();
    expect(await trafficJobs(machine)).toHaveLength(0);
});

test('get_site_traffic and the API show the same numbers as the tab', async () => {
    const [workspace, machine] = await trafficApp();
    await machine.forceFill({ traffic: { enabled: true, previous: true, job: null, sites: 1 } }).save();
    await sendTraffic(machine, [rollupOf('shop', minuteAgo(1))]);

    const result = await mcpCall(workspace, await mcpKey(workspace, null, [Scopes.READ]), 'get_site_traffic', { machine: 'web-1', app: 'shop', range: '24h' });
    expect(result.error, result.text).toBe(false);
    const data = result.data as Bag & { summary: Bag; paths: Bag[] };
    expect(data).toMatchObject({ app: 'shop', collecting: true, range: '24h', note: null });
    expect(data.summary.requests).toBe(120);
    expect(data.paths[0].name).toBe('/');

    const bad = await mcpCall(workspace, await mcpKey(workspace), 'get_site_traffic', { machine: 'web-1', app: 'shop', range: '1y' });
    expect(bad.error).toBe(true);

    const [, secret] = await McpToken.issueKey(workspace, await ownerOf(workspace), 'CI', [Scopes.READ], McpToken.API);
    (await withHeader('Authorization', `Bearer ${secret}`).getJson(`/api/v1/machines/${machine.id}/apps/shop/traffic?range=1h`))
        .assertOk()
        .assertJsonPath('data.range', '1h')
        .assertJsonPath('data.step', 60)
        .assertJsonPath('data.summary.requests', 120);
    (await withHeader('Authorization', `Bearer ${secret}`).getJson(`/api/v1/machines/${machine.id}/apps/shop/traffic?range=7d`))
        .assertOk()
        .assertJsonPath('data.range', '7d')
        .assertJsonPath('data.step', 3600);
});
