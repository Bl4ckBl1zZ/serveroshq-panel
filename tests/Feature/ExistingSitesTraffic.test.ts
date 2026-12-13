/** tests/Feature/ExistingSitesTrafficTest.php */
import crypto from 'node:crypto';
import { beforeEach, expect, test } from 'vitest';
import { Plan } from '@/server/enums/Plan';
import { now, travelTo } from '@/server/laravel/clock';
import { Activity } from '@/server/models/Activity';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import { McpToken, Scopes } from '@/server/models/McpToken';
import { TrafficRollup } from '@/server/models/TrafficRollup';
import type { Workspace } from '@/server/models/Workspace';
import { ActivityLine } from '@/server/support/Activity/ActivityLine';
import { ExistingSites } from '@/server/support/Traffic/ExistingSites';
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

function reportedSite(key: string, overrides: Bag = {}): Bag {
    return {
        site: key,
        server: key.startsWith('apache.') ? 'apache' : 'nginx',
        names: [key.slice(key.indexOf('.') + 1)],
        logs: ['/var/log/nginx/access.log'],
        timed: false,
        shared: false,
        copy: false,
        configs: ['/etc/nginx/sites-enabled/default'],
        upstream_ports: [],
        ...overrides,
    };
}

async function webServerMachine(daemon = '0.1.1-pre.47', proxy = 'none'): Promise<[Workspace, Machine, string]> {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1' });
    await machine
        .forceFill({
            uid: crypto.randomUUID(),
            last_seen_at: now(),
            daemon_version: daemon,
            proxy,
            traffic: { enabled: true, previous: true, job: null, sites: 0 },
            inventory: {
                scanned_at: now().getTimestamp(),
                complete: true,
                listeners: [],
                services: [
                    { key: 'systemd:nginx.service', name: 'nginx', kind: 'web_server', manager: 'systemd', status: 'running', ports: [80, 443], details: [] },
                    { key: 'systemd:apache2.service', name: 'apache2', kind: 'web_server', manager: 'systemd', status: 'running', ports: [8080], details: [] },
                    { key: 'systemd:node-api.service', name: 'node-api', kind: 'app', manager: 'systemd', status: 'running', ports: [3000], details: [] },
                ],
            },
        })
        .save();

    return [workspace, machine, workspace.url()];
}

async function sendSiteEnvelopes(machine: Machine, payload: Bag): Promise<void> {
    (await withHeaders({ 'X-Gateway-Secret': 'test-gateway-secret' }).postJson(`/api/gateway/machines/${machine.uid}/ingest`, { envelopes: [{ v: 1, kind: 'telemetry', payload: { samples: [], ...payload } }] })).assertOk();
}

function siteMinute(site: string, minutesAgo: number, overrides: Bag = {}): Bag {
    return {
        site,
        minute: Math.floor(now().getTimestamp() / 60) * 60 - minutesAgo * 60,
        requests: 200,
        status_2xx: 180,
        status_3xx: 0,
        status_4xx: 10,
        status_5xx: 10,
        bytes: 5000,
        p50_ms: null,
        p95_ms: null,
        visitors: 40,
        paths: [['/', 120]],
        referrers: [],
        ...overrides,
    };
}

async function withSites(machine: Machine): Promise<void> {
    await sendSiteEnvelopes(machine, {
        traffic_sites: [
            reportedSite('nginx.shop.example.com', { names: ['shop.example.com', 'www.shop.example.com'] }),
            reportedSite('nginx.log.access.log-1a2b3c', { names: ['blog.example.com', 'docs.example.com'], shared: true }),
            reportedSite('nginx.api.example.com', { names: ['api.example.com'], logs: ['/var/log/nginx/api.log'], timed: true, upstream_ports: [3000] }),
            reportedSite('apache.legacy.example.com', { logs: ['/var/log/apache2/access.log'] }),
        ],
    });
}

async function sendEnvelopesForJob(machine: Machine, jobId: string, state: string, result: Bag | null = null): Promise<void> {
    const payload: Bag = { job_id: jobId, state };
    if (result !== null) payload.result = result;
    (await withHeaders({ 'X-Gateway-Secret': 'test-gateway-secret' }).postJson(`/api/gateway/machines/${machine.uid}/ingest`, { envelopes: [{ v: 1, kind: 'job_update', payload }] })).assertOk();
}

test('telemetry keeps the reported list of web server sites, cleaned, and their minutes under their own keys', async () => {
    const [, machine] = await webServerMachine();

    await sendSiteEnvelopes(machine, {
        traffic: [siteMinute('nginx.shop.example.com', 1), siteMinute('shop', 1)],
        traffic_sites: [
            reportedSite('nginx.shop.example.com', { names: ['shop.example.com', 42], upstream_ports: [3000, 99999, 'x'] }),
            reportedSite('shop'),
            reportedSite('caddy.shop.example.com', { server: 'caddy' }),
            'nonsense',
        ],
    });

    await machine.refresh();
    const empty = { container: null, apps: [], catchAll: false, roots: [], sockets: [], unlogged: null };
    expect(ExistingSites.all(machine)).toEqual([
        {
            site: 'nginx.shop.example.com',
            server: 'nginx',
            names: ['shop.example.com'],
            logs: ['/var/log/nginx/access.log'],
            timed: false,
            shared: false,
            copy: false,
            configs: ['/etc/nginx/sites-enabled/default'],
            ports: [3000],
            // Daemons before Caddy and containers only ever changed host nginx and Apache.
            ...empty,
            editable: true,
            manual: false,
        },
        {
            site: 'caddy.shop.example.com',
            server: 'caddy',
            names: ['shop.example.com'],
            logs: ['/var/log/nginx/access.log'],
            timed: false,
            shared: false,
            copy: false,
            configs: ['/etc/nginx/sites-enabled/default'],
            ports: [],
            ...empty,
            editable: false,
            manual: false,
        },
    ]);
    expect(await TrafficRollup.query().orderBy('site').pluck('site')).toEqual(['nginx.shop.example.com', 'shop']);

    // A batch without the list leaves it be; an empty list empties it.
    await sendSiteEnvelopes(machine, { traffic: [siteMinute('shop', 2)] });
    expect(ExistingSites.all((await machine.fresh())!)).toHaveLength(2);
    await sendSiteEnvelopes(machine, { traffic_sites: [] });
    expect(ExistingSites.all((await machine.fresh())!)).toEqual([]);
});

test('a web server’s page lists its sites with their last day, and each one opens its own report', async () => {
    const [workspace, machine, base] = await webServerMachine();
    await withSites(machine);
    await sendSiteEnvelopes(machine, { traffic: [siteMinute('nginx.shop.example.com', 1), siteMinute('nginx.shop.example.com', 2)] });
    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: 'viewer' });

    (await actingAs(viewer).get(base + `/machines/${machine.id}/services/systemd:nginx.service/traffic`))
        .assertOk()
        .assertInertia((page) =>
            page
                .where('siteTraffic.server', 'nginx')
                .where('siteTraffic.collecting', true)
                .has('siteTraffic.sites', 3)
                .where('siteTraffic.sites.0.site', 'nginx.shop.example.com')
                .where('siteTraffic.sites.0.label', 'shop.example.com')
                .where('siteTraffic.sites.0.lastDay', { requests: 400, errors: 20, clientErrors: 20, visitors: 80 })
                .where('siteTraffic.sites.1.label', 'access.log (2 sites)')
                .where('siteTraffic.sites.1.existing.shared', true)
                .where('siteTraffic.sites.2.label', 'api.example.com'),
        );

    (await actingAs(viewer).get(base + `/machines/${machine.id}/services/systemd:apache2.service`)).assertInertia((page) => page.where('siteTraffic.server', 'Apache').has('siteTraffic.sites', 1));
    // An app the user's nginx passes requests to shows that site.
    (await actingAs(viewer).get(base + `/machines/${machine.id}/services/systemd:node-api.service`)).assertInertia((page) =>
        page.where('siteTraffic.server', null).where('siteTraffic.sites.0.site', 'nginx.api.example.com'),
    );

    (await actingAs(viewer).getJson(base + `/machines/${machine.id}/sites/nginx.shop.example.com/traffic?range=24h`))
        .assertOk()
        .assertJsonPath('existing.server', 'nginx')
        .assertJsonPath('existing.timed', false)
        .assertJsonPath('domain', 'shop.example.com')
        .assertJsonPath('summary.requests', 400)
        .assertJsonPath('summary.p95', null);
    (await actingAs(viewer).getJson(base + `/machines/${machine.id}/sites/nginx.shop.example.com/traffic?range=1h`))
        .assertOk()
        .assertJsonPath('range', '1h')
        .assertJsonPath('step', 60)
        .assertJsonPath('series.57.requests', 200)
        .assertJsonPath('series.58.requests', 200);
    (await actingAs(viewer).getJson(base + `/machines/${machine.id}/sites/nginx.nope.example.com/traffic`)).assertNotFound();

    const other = await WorkspaceFactory.new().create();
    (await actingAs(await ownerOf(other)).getJson(other.url() + `/machines/${machine.id}/sites/nginx.shop.example.com/traffic`)).assertNotFound();
});

test('machines whose daemon doesn’t count web server sites say so on the tab and show no numbers', async () => {
    const [workspace, machine, base] = await webServerMachine();
    await withSites(machine);
    await machine.forceFill({ daemon_version: '0.1.1-pre.46', proxy: 'caddy' }).save();
    const owner = await ownerOf(workspace);

    (await actingAs(owner).get(base + `/machines/${machine.id}/services/systemd:nginx.service`)).assertInertia((page) =>
        page
            .where('siteTraffic.role', 'server')
            .where('siteTraffic.server', 'nginx')
            .where('siteTraffic.blocked', null)
            .where('siteTraffic.update', 'Update the ServerOS daemon on web-1 to v0.1.1-pre.47 or later to count this service’s traffic.')
            .where('siteTraffic.sites', []),
    );
    (await actingAs(owner).getJson(base + `/machines/${machine.id}/sites/nginx.shop.example.com/traffic`)).assertNotFound();
    expect((await TrafficSwitch.props(machine)).existing).toBeNull();
});

test('the machine’s traffic table lists the apps and the web server’s sites with their last day', async () => {
    const [workspace, machine, base] = await webServerMachine('0.1.1-pre.47', 'caddy');
    await withSites(machine);
    const inventory = { ...(machine.inventory as Bag) };
    inventory.services = [...(inventory.services as unknown[]), { key: 'docker:abc', name: 'serveros-shop-bbbbbbbbbbbb', kind: 'app', status: 'running', details: { managed: 'true' } }];
    await machine.forceFill({ inventory }).save();
    await DaemonJob.query().create({
        id: crypto.randomUUID(),
        machine_id: machine.id,
        user_id: workspace.owner_id,
        kind: 'deploy',
        service: 'shop',
        state: 'succeeded',
        command: { job: { type: 'deploy', service: 'shop', repo: 'https://github.com/acme/shop', commit: '1'.repeat(40), port: 3000, domains: ['shop.acme.io'] } },
    });
    await sendSiteEnvelopes(machine, { traffic: [siteMinute('shop', 1, { requests: 900 }), siteMinute('nginx.api.example.com', 1)] });

    const sites = (await actingAs(await ownerOf(workspace)).getJson(`${base}/machines/${machine.id}/traffic/sites`))
        .assertOk()
        .assertJsonPath('collecting', true)
        .assertJsonPath('existing', true)
        .json('sites') as Bag[];

    expect(sites.map((s) => s.site)).toEqual(['shop', 'nginx.api.example.com', 'nginx.log.access.log-1a2b3c', 'apache.legacy.example.com', 'nginx.shop.example.com']);
    expect(sites[0]).toMatchObject({ kind: 'app', name: 'shop', server: 'ServerOS', names: ['shop.acme.io'], requests: 900, url: `/machines/${machine.id}/services/app:shop/traffic` });
    expect(sites[1]).toMatchObject({ kind: 'existing', server: 'nginx', requests: 200, errors: 10, timed: true, url: `/machines/${machine.id}/services/systemd:nginx.service/traffic?site=nginx.api.example.com` });
    expect(sites[3].url).toBe(`/machines/${machine.id}/services/systemd:apache2.service/traffic?site=apache.legacy.example.com`);
});

test('response times for a site are asked for first, then added, by someone who manages machines', async () => {
    const [workspace, machine, base] = await webServerMachine();
    await withSites(machine);
    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer.id, { role: 'viewer' });
    const owner = await ownerOf(workspace);
    const url = `${base}/machines/${machine.id}/sites/nginx.shop.example.com/timing`;

    (await actingAs(viewer).postJson(url, { apply: false })).assertForbidden();

    const jobId = String((await actingAs(owner).postJson(url, { apply: false })).assertStatus(202).json('jobId'));
    const job = (await DaemonJob.query().findOrFail(jobId)) as DaemonJob;
    expect(job.kind).toBe('traffic_timing');
    expect((job.command as Bag).job).toEqual({ type: 'traffic_timing', site: 'nginx.shop.example.com', apply: false });
    expect(await Activity.query().where('action', 'machine.traffic_timing').count()).toBe(0);

    const lines = ['# Added by ServerOS: a copy of this site’s access log with response times.', 'access_log /var/log/serveros-traffic/existing/nginx.shop.example.com.log serveros_timed;'];
    await sendEnvelopesForJob(machine, jobId, 'succeeded', {
        site: 'nginx.shop.example.com',
        applied: false,
        changes: [{ file: '/etc/nginx/sites-enabled/shop', new: false, at: 'server block 1 (shop.example.com), before its closing line', lines }],
        check: 'nginx -t',
        reload: 'nginx -s reload',
    });
    (await actingAs(viewer).getJson(`${url}/${jobId}`)).assertOk().assertJsonPath('state', 'succeeded').assertJsonPath('result.changes.0.lines', lines);
    (await actingAs(viewer).getJson(`${base}/machines/${machine.id}/sites/nginx.api.example.com/timing/${jobId}`)).assertNotFound();

    const applied = String((await actingAs(owner).postJson(url, { apply: true })).assertStatus(202).json('jobId'));
    expect((((await DaemonJob.query().findOrFail(applied)) as DaemonJob).command as Bag & { job: Bag }).job.apply).toBe(true);
    const activity = await Activity.query().where('action', 'machine.traffic_timing').get();
    expect(activity).toHaveLength(1);
    expect((await ActivityLine.describe(activity[0], false)).verb).toBe('added response times to shop.example.com’s access log on');

    // A log that has times already needs none.
    (await actingAs(owner).postJson(`${base}/machines/${machine.id}/sites/nginx.api.example.com/timing`, { apply: false })).assertStatus(409);
    (await actingAs(owner).postJson(`${base}/machines/${machine.id}/sites/nginx.nope.example.com/timing`, { apply: false })).assertNotFound();
});

test('with a daemon that counts web server sites, traffic can be turned on with no proxy, and the count comes back', async () => {
    const [workspace, machine, base] = await webServerMachine('0.1.1-pre.47', 'none');
    await machine.forceFill({ traffic: null }).save();

    (await actingAs(await ownerOf(workspace)).putJson(`${base}/machines/${machine.id}/traffic`, { enabled: true })).assertStatus(202);
    const jobs = await DaemonJob.query().where('machine_id', machine.id).where('kind', 'traffic').get();
    expect(jobs).toHaveLength(1);
    await sendEnvelopesForJob(machine, jobs[0].id, 'succeeded', { enabled: true, sites: 0, existing: 4 });

    expect(await TrafficSwitch.props((await machine.fresh())!)).toMatchObject({ enabled: true, blocked: null, sites: 0, existing: 4 });

    await machine.forceFill({ daemon_version: '0.1.1-pre.46' }).save();
    expect(await TrafficSwitch.blocked(machine)).toBe('No proxy serves sites on web-1, so there are no visits to count.');
});

test('list_site_traffic and get_site_traffic read the web server’s sites, and so does the API', async () => {
    const [workspace, machine] = await webServerMachine();
    await withSites(machine);
    await sendSiteEnvelopes(machine, { traffic: [siteMinute('nginx.shop.example.com', 1)] });
    const key = await mcpKey(workspace, null, [Scopes.READ]);

    const list = await mcpCall(workspace, key, 'list_site_traffic', { machine: 'web-1' });
    expect(list.error, list.text).toBe(false);
    const listed = list.data as Bag & { sites: Bag[] };
    expect(listed.countsWebServerSites).toBe(true);
    expect(listed.sites.find((s) => s.site === 'nginx.shop.example.com')).toMatchObject({ kind: 'existing', requests: 200, timed: false });

    const one = await mcpCall(workspace, key, 'get_site_traffic', { machine: 'web-1', site: 'nginx.shop.example.com' });
    expect(one.error, one.text).toBe(false);
    const data = one.data as Bag & { existing: Bag; summary: Bag };
    expect(data.existing.timed).toBe(false);
    expect(data.summary.requests).toBe(200);
    expect(String(data.pageUrl)).toContain('/services/systemd:nginx.service/traffic?site=nginx.shop.example.com');

    const missing = await mcpCall(workspace, key, 'get_site_traffic', { machine: 'web-1', site: 'nginx.nope.test' });
    expect(missing.error).toBe(true);
    expect(missing.text).toContain('list_site_traffic');
    expect((await mcpCall(workspace, key, 'get_site_traffic', { machine: 'web-1' })).error).toBe(true);

    const [, secret] = await McpToken.issueKey(workspace, await ownerOf(workspace), 'CI', [Scopes.READ], McpToken.API);
    (await withHeader('Authorization', `Bearer ${secret}`).getJson(`/api/v1/machines/${machine.id}/sites/nginx.shop.example.com/traffic?range=7d`))
        .assertOk()
        .assertJsonPath('data.range', '7d')
        .assertJsonPath('data.existing.server', 'nginx');
    (await withHeader('Authorization', `Bearer ${secret}`).getJson(`/api/v1/machines/${machine.id}/traffic`)).assertOk().assertJsonPath('data.collecting', true);
});
