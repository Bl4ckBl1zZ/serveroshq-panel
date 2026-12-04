/** tests/Feature/AnySiteTrafficTest.php */
import crypto from 'node:crypto';
import { beforeEach, expect, test } from 'vitest';
import { Plan } from '@/server/enums/Plan';
import { now, travelTo } from '@/server/laravel/clock';
import { Activity } from '@/server/models/Activity';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import { Scopes } from '@/server/models/McpToken';
import type { Workspace } from '@/server/models/Workspace';
import { ActivityLine } from '@/server/support/Activity/ActivityLine';
import { ExistingSites } from '@/server/support/Traffic/ExistingSites';
import { SiteTraffic } from '@/server/support/Traffic/SiteTraffic';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, mcpCall, mcpKey, withHeaders, withoutDefer } from '@tests/harness';
import { fakeGateway, ownerOf } from './AppsDeploy.helpers';

type Bag = Record<string, unknown>;

beforeEach(() => {
    fakeGateway();
    withoutDefer();
    travelTo('2026-11-20 12:30:20');
});

/**
 * A machine shaped like production: Caddy with a site per name, a catch-all and a site with no
 * log; Laravel's queue and SSR as systemd services in the app's folder; php-fpm behind a socket;
 * and containers (Traefik with routers on labels, an app it sends to, nginx).
 */
async function anySiteMachine(daemon = '0.1.1-pre.48', collecting = true): Promise<[Workspace, Machine, string]> {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1' });
    const service = (key: string, name: string, kind: string, extra: Bag = {}): Bag => ({ key, name, kind, manager: key.startsWith('docker:') ? 'docker' : 'systemd', status: 'running', ports: [], details: [], ...extra });
    await machine
        .forceFill({
            uid: crypto.randomUUID(),
            last_seen_at: now(),
            daemon_version: daemon,
            proxy: 'caddy',
            traffic: { enabled: collecting, previous: collecting, job: null, sites: 0 },
            inventory: {
                scanned_at: now().getTimestamp(),
                complete: true,
                listeners: [],
                services: [
                    service('systemd:caddy.service', 'caddy', 'web_server', { ports: [80, 443] }),
                    service('systemd:serveros-queue.service', 'serveros-queue', 'app', { working_dir: '/var/www/serveros' }),
                    service('systemd:serveros-ssr.service', 'serveros-ssr', 'app', { working_dir: '/var/www/serveros/', ports: [13714] }),
                    service('systemd:php8.4-fpm.service', 'php8.4-fpm', 'runtime'),
                    service('systemd:other.service', 'other', 'app', { working_dir: '/var/www2', ports: [4000] }),
                    service('systemd:postgresql.service', 'postgresql', 'database', { ports: [5432] }),
                    service('docker:aaaaaaaaaaaa', 'coolify-proxy', 'container', { ports: [80, 443], details: { image: 'traefik:v3.1' } }),
                    service('docker:bbbbbbbbbbbb', 'shop-app', 'container', { ports: [3000] }),
                    service('docker:cccccccccccc', 'web', 'container', { ports: [8080], details: { image: 'nginx:alpine' } }),
                ],
            },
            traffic_sites: ExistingSites.stored([
                { site: 'caddy.any', server: 'caddy', names: [], logs: ['/var/log/caddy/access.log'], timed: true, configs: ['/etc/caddy/Caddyfile'], catch_all: true, roots: ['/var/www/serveros/public'], sockets: ['/run/php/php8.4-fpm.sock'], editable: true },
                { site: 'caddy.gateway.serveros.com', server: 'caddy', names: ['gateway.serveros.com'], logs: ['/var/log/caddy/access.log'], timed: true, configs: ['/etc/caddy/Caddyfile'], roots: ['/var/www/serveros/public'], sockets: ['/run/php/php8.4-fpm-daemon.sock'], editable: true },
                { site: 'caddy.releases.serveros.com', server: 'caddy', names: ['releases.serveros.com'], logs: ['/var/log/caddy/access.log'], timed: true, configs: ['/etc/caddy/Caddyfile'], roots: ['/var/www/serveros-releases/shared/public/releases/daemon'], editable: true },
                { site: 'caddy.quiet.test', server: 'caddy', names: ['quiet.test'], configs: ['/etc/caddy/Caddyfile'], unlogged: 'off', editable: true },
                { site: 'traefik-coolify-proxy.shop.test', server: 'traefik', names: ['shop.test'], logs: ['/dev/stdout'], timed: true, configs: ['its command line'], container: 'coolify-proxy', upstream_containers: ['shop-app'] },
                { site: 'nginx-web.static.test', server: 'nginx', names: ['static.test'], logs: ['/var/log/nginx/access.log'], configs: ['/etc/nginx/conf.d/default.conf'], container: 'web', roots: ['/var/www/serveros/public'] },
                { site: 'nginx-web.quiet.test', server: 'nginx', names: ['quiet.test'], configs: ['/etc/nginx/conf.d/default.conf'], container: 'web', unlogged: 'off' },
            ]),
        })
        .save();

    return [workspace, machine, workspace.url()];
}

function anySiteMinute(site: string, requests: number): Bag {
    return {
        site,
        minute: Math.floor(now().getTimestamp() / 60) * 60 - 60,
        requests,
        status_2xx: requests,
        status_3xx: 0,
        status_4xx: 0,
        status_5xx: 0,
        bytes: 100,
        p50_ms: 10.0,
        p95_ms: 40.0,
        visitors: 1,
        paths: [['/', requests]],
        referrers: [],
    };
}

async function sendAnySiteTraffic(machine: Machine, rollups: unknown[]): Promise<void> {
    (await withHeaders({ 'X-Gateway-Secret': 'test-gateway-secret' }).postJson(`/api/gateway/machines/${machine.uid}/ingest`, { envelopes: [{ v: 1, kind: 'telemetry', payload: { samples: [], traffic: rollups } }] })).assertOk();
}

const commandOf = async (id: string): Promise<Bag> => (((await DaemonJob.query().findOrFail(id)) as DaemonJob).command as Bag & { job: Bag }).job;

test('the reported sites keep what ties them to services, and junk is dropped', async () => {
    const [, machine] = await anySiteMachine();
    const sites = Object.fromEntries(ExistingSites.all(machine).map((s) => [s.site, s]));

    expect(Object.keys(sites)).toHaveLength(7);
    expect(sites['caddy.any']).toMatchObject({ catchAll: true, roots: ['/var/www/serveros/public'], sockets: ['/run/php/php8.4-fpm.sock'], editable: true, unlogged: null });
    expect(sites['caddy.quiet.test']).toMatchObject({ unlogged: 'off', logs: [] });
    expect(sites['traefik-coolify-proxy.shop.test']).toMatchObject({ container: 'coolify-proxy', apps: ['shop-app'], editable: false });
    expect(ExistingSites.label(sites['caddy.any'])).toBe('All other hosts');

    const cleaned = ExistingSites.stored([
        { site: 'caddy.x.test', server: 'nginx' },
        { site: 'traefik-Bad Name.x', server: 'traefik' },
        { site: 'log.api', server: 'log', names: ['api'], logs: ['/srv/api/access.log'], manual: true },
        { site: 'caddy.y.test', server: 'caddy', container: '../etc', unlogged: 'maybe' },
    ]).sites;
    expect(cleaned.map((s) => s.site)).toEqual(['log.api', 'caddy.y.test']);
    expect(cleaned[1]).toMatchObject({ container: null, unlogged: null });
});

test('a Laravel app’s systemd services show the Caddy sites whose root is in their folder', async () => {
    const [workspace, machine, base] = await anySiteMachine();
    await sendAnySiteTraffic(machine, [anySiteMinute('caddy.any', 500), anySiteMinute('caddy.gateway.serveros.com', 50)]);
    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: 'viewer' });

    for (const key of ['systemd:serveros-queue.service', 'systemd:serveros-ssr.service']) {
        (await actingAs(viewer).get(base + `/machines/${machine.id}/services/${key}/traffic`))
            .assertOk()
            .assertInertia((page) =>
                page
                    .where('siteTraffic.role', 'app')
                    .where('siteTraffic.server', null)
                    .where('siteTraffic.update', null)
                    .has('siteTraffic.sites', 2)
                    .where('siteTraffic.sites.0.site', 'caddy.any')
                    .where('siteTraffic.sites.0.label', 'All other hosts')
                    .where('siteTraffic.sites.0.where', 'Caddy')
                    .where('siteTraffic.sites.0.domain', null)
                    .where('siteTraffic.sites.0.lastDay.requests', 500)
                    .where('siteTraffic.sites.1.site', 'caddy.gateway.serveros.com'),
            );
    }

    // /var/www must not match /var/www2: that one has nothing in front of it.
    (await actingAs(viewer).get(base + `/machines/${machine.id}/services/systemd:other.service/traffic`)).assertInertia((page) =>
        page.where('siteTraffic.role', 'app').where('siteTraffic.sites', []).where('siteTraffic.ports', [4000]).where('siteTraffic.canAddFile', true),
    );

    // php-fpm serves the sockets both sites pass PHP to.
    (await actingAs(viewer).get(base + `/machines/${machine.id}/services/systemd:php8.4-fpm.service/traffic`)).assertInertia((page) => page.has('siteTraffic.sites', 2));

    // Databases get no Traffic tab.
    (await actingAs(viewer).get(base + `/machines/${machine.id}/services/systemd:postgresql.service`)).assertInertia((page) => page.where('siteTraffic', null));
});

test('a web server’s page lists its own sites, the ones with no log last, and containers count as theirs', async () => {
    const [workspace, machine, base] = await anySiteMachine();
    await sendAnySiteTraffic(machine, [anySiteMinute('caddy.releases.serveros.com', 5), anySiteMinute('caddy.any', 500)]);
    const owner = await ownerOf(workspace);

    (await actingAs(owner).get(base + `/machines/${machine.id}/services/systemd:caddy.service/traffic`)).assertInertia((page) =>
        page
            .where('siteTraffic.role', 'server')
            .where('siteTraffic.server', 'Caddy')
            .where('siteTraffic.canAddFile', false)
            .has('siteTraffic.sites', 4)
            .where('siteTraffic.sites.0.site', 'caddy.any')
            .where('siteTraffic.sites.1.site', 'caddy.releases.serveros.com')
            .where('siteTraffic.sites.3.site', 'caddy.quiet.test')
            .where('siteTraffic.sites.3.existing.unlogged', 'off')
            .where('siteTraffic.sites.3.existing.canChange', true),
    );

    // Traefik in a container, found by its image, with its own sites.
    (await actingAs(owner).get(base + `/machines/${machine.id}/services/docker:aaaaaaaaaaaa/traffic`)).assertInertia((page) =>
        page
            .where('siteTraffic.role', 'server')
            .where('siteTraffic.server', 'Traefik')
            .has('siteTraffic.sites', 1)
            .where('siteTraffic.sites.0.existing.container', 'coolify-proxy')
            .where('siteTraffic.sites.0.existing.canChange', false),
    );

    // The app container Traefik's router sends to has that one site.
    (await actingAs(owner).get(base + `/machines/${machine.id}/services/docker:bbbbbbbbbbbb/traffic`)).assertInertia((page) =>
        page.where('siteTraffic.role', 'app').has('siteTraffic.sites', 1).where('siteTraffic.sites.0.site', 'traefik-coolify-proxy.shop.test').where('siteTraffic.sites.0.where', 'Traefik in coolify-proxy'),
    );

    // nginx in a container: only its sites, not the host's, though a root matches.
    (await actingAs(owner).get(base + `/machines/${machine.id}/services/docker:cccccccccccc/traffic`)).assertInertia((page) =>
        page.where('siteTraffic.server', 'nginx').has('siteTraffic.sites', 2).where('siteTraffic.sites.1.existing.unlogged', 'off'),
    );
});

test('with traffic off or an older daemon the tab still shows, saying what to do', async () => {
    const [workspace, machine, base] = await anySiteMachine(undefined, false);
    const owner = await ownerOf(workspace);
    (await actingAs(owner).get(base + `/machines/${machine.id}/services/systemd:serveros-queue.service/traffic`)).assertInertia((page) =>
        page.where('siteTraffic.collecting', false).has('siteTraffic.sites', 2),
    );

    // A daemon that counts host nginx and Apache only: Caddy needs the newer one.
    await machine.forceFill({ daemon_version: '0.1.1-pre.47', traffic_sites: null }).save();
    (await actingAs(owner).get(base + `/machines/${machine.id}/services/systemd:caddy.service/traffic`)).assertInertia((page) =>
        page
            .where('siteTraffic.role', 'server')
            .where('siteTraffic.sites', [])
            .where('siteTraffic.update', 'Update the ServerOS daemon on web-1 to v0.1.1-pre.48 or later to count this service’s traffic.'),
    );
    (await actingAs(owner).get(base + `/machines/${machine.id}/services/systemd:other.service/traffic`)).assertInertia((page) =>
        page.where('siteTraffic.canAddFile', false).where('siteTraffic.update', 'Update the ServerOS daemon on web-1 to v0.1.1-pre.48 or later to count this service’s traffic.'),
    );
});

test('the machine’s table links each site to its web server’s page and lists unlogged ones last', async () => {
    const [workspace, machine, base] = await anySiteMachine();
    await sendAnySiteTraffic(machine, [anySiteMinute('caddy.any', 500), anySiteMinute('traefik-coolify-proxy.shop.test', 20)]);

    const sites = (await actingAs(await ownerOf(workspace)).getJson(`${base}/machines/${machine.id}/traffic/sites`)).assertOk().json('sites') as Bag[];
    expect(sites.slice(0, 2).map((s) => s.site)).toEqual(['caddy.any', 'traefik-coolify-proxy.shop.test']);
    expect(sites[0]).toMatchObject({ name: 'All other hosts', server: 'Caddy', catchAll: true, url: `/machines/${machine.id}/services/systemd:caddy.service/traffic?site=caddy.any` });
    expect(sites.find((s) => s.site === 'traefik-coolify-proxy.shop.test')).toMatchObject({
        server: 'Traefik',
        container: 'coolify-proxy',
        url: `/machines/${machine.id}/services/docker:aaaaaaaaaaaa/traffic?site=traefik-coolify-proxy.shop.test`,
    });
    expect(sites.slice(-2).map((s) => s.unlogged)).toEqual(['off', 'off']);
    expect(await SiteTraffic.sites(machine)).toHaveLength(7);
});

test('a site’s log is started and stopped by someone who manages machines, dry run first', async () => {
    const [workspace, machine, base] = await anySiteMachine();
    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer.id, { role: 'viewer' });
    const owner = await ownerOf(workspace);
    const url = `${base}/machines/${machine.id}/sites/caddy.quiet.test/logging`;

    (await actingAs(viewer).postJson(url, { action: 'add', apply: false })).assertForbidden();

    const jobId = String((await actingAs(owner).postJson(url, { action: 'add', apply: false })).assertStatus(202).json('jobId'));
    expect(await commandOf(jobId)).toEqual({ type: 'traffic_logging', site: 'caddy.quiet.test', action: 'add', apply: false });
    expect(await Activity.query().where('action', 'machine.traffic_logging').count()).toBe(0);
    (await actingAs(viewer).getJson(`${url}/${jobId}`)).assertOk().assertJsonPath('state', 'queued');
    (await actingAs(viewer).getJson(`${base}/machines/${machine.id}/sites/caddy.any/logging/${jobId}`)).assertNotFound();

    (await actingAs(owner).postJson(url, { action: 'add', apply: true })).assertStatus(202);
    const logged = await Activity.query().where('action', 'machine.traffic_logging').get();
    expect(logged).toHaveLength(1);
    expect((await ActivityLine.describe(logged[0], false)).verb).toBe('started logging quiet.test on');

    // Nothing ServerOS added to take out; containers aren't changed; old daemons can't.
    (await actingAs(owner).postJson(url, { action: 'remove', apply: false })).assertStatus(409);
    (await actingAs(owner).postJson(`${base}/machines/${machine.id}/sites/nginx-web.quiet.test/logging`, { action: 'add', apply: false }))
        .assertStatus(409)
        .assertJsonPath('error', 'This site’s server runs in the container web, so ServerOS won’t change its config. Turn on its access log in the container’s config instead.');
    (await actingAs(owner).postJson(url, { action: 'sideways', apply: false })).assertStatus(422);

    await machine.forceFill({ daemon_version: '0.1.1-pre.47' }).save();
    (await actingAs(owner).postJson(url, { action: 'add', apply: false })).assertStatus(409);
});

test('a log ServerOS added can be taken out again', async () => {
    const [workspace, machine, base] = await anySiteMachine();
    const stored = machine.traffic_sites as Bag & { sites: Bag[] };
    const sites = { ...stored, sites: [...stored.sites] };
    sites.sites[3] = { ...sites.sites[3], copy: true, unlogged: null, logs: ['/var/log/serveros-traffic/existing/caddy.quiet.test.log'] };
    await machine.forceFill({ traffic_sites: sites }).save();
    const owner = await ownerOf(workspace);
    const url = `${base}/machines/${machine.id}/sites/caddy.quiet.test/logging`;

    (await actingAs(owner).postJson(url, { action: 'add', apply: false })).assertStatus(409);
    const jobId = String((await actingAs(owner).postJson(url, { action: 'remove', apply: true })).assertStatus(202).json('jobId'));
    expect((await commandOf(jobId)).action).toBe('remove');
    const logged = await Activity.query().where('action', 'machine.traffic_logging').get();
    expect(logged).toHaveLength(1);
    expect((await ActivityLine.describe(logged[0], false)).verb).toBe('took ServerOS’s log out of quiet.test’s config on');
});

test('an app’s own log file can be counted and stopped', async () => {
    const [workspace, machine, base] = await anySiteMachine();
    const owner = await ownerOf(workspace);

    (await actingAs(owner).postJson(base + `/machines/${machine.id}/traffic/files`, { name: 'other', path: '/proc/self/environ' })).assertStatus(422);
    (await actingAs(owner).postJson(base + `/machines/${machine.id}/traffic/files`, { name: 'other', path: 'relative.log' })).assertStatus(422);
    const jobId = String((await actingAs(owner).postJson(base + `/machines/${machine.id}/traffic/files`, { name: 'other', path: '/var/www2/storage/access.log' })).assertStatus(202).json('jobId'));
    expect(await commandOf(jobId)).toEqual({ type: 'traffic_source', action: 'add', name: 'other', path: '/var/www2/storage/access.log' });
    (await actingAs(owner).getJson(base + `/machines/${machine.id}/traffic/files/${jobId}`)).assertOk().assertJsonPath('state', 'queued');

    // Once the daemon reports it, the app's page shows it, and it can be stopped.
    const sites = (machine.traffic_sites as { sites: Bag[] }).sites;
    await machine
        .forceFill({
            traffic_sites: ExistingSites.stored([
                ...sites.map((s) => ({ ...s, upstream_ports: s.ports, upstream_containers: s.apps, catch_all: s.catchAll })),
                { site: 'log.other', server: 'log', names: ['other'], logs: ['/var/www2/storage/access.log'], manual: true },
            ]),
        })
        .save();
    (await actingAs(owner).get(base + `/machines/${machine.id}/services/systemd:other.service/traffic`)).assertInertia((page) => page.has('siteTraffic.sites', 1).where('siteTraffic.sites.0.where', 'Log file'));
    const removed = String((await actingAs(owner).deleteJson(base + `/machines/${machine.id}/traffic/files/log.other`)).assertStatus(202).json('jobId'));
    expect(await commandOf(removed)).toEqual({ type: 'traffic_source', action: 'remove', name: 'log.other' });
    (await actingAs(owner).deleteJson(base + `/machines/${machine.id}/traffic/files/caddy.any`)).assertNotFound();
});

test('list_site_traffic, get_site_traffic and change_site_logging cover every kind of site', async () => {
    const [workspace] = await anySiteMachine();
    const read = await mcpKey(workspace, null, [Scopes.READ]);
    const write = await mcpKey(workspace, null, [Scopes.READ, Scopes.WRITE]);

    const list = await mcpCall(workspace, read, 'list_site_traffic', { machine: 'web-1' });
    expect(list.error, list.text).toBe(false);
    expect((list.data as { sites: Bag[] }).sites.find((s) => s.site === 'caddy.quiet.test')).toMatchObject({ server: 'Caddy', unlogged: 'off' });

    const one = await mcpCall(workspace, read, 'get_site_traffic', { machine: 'web-1', site: 'caddy.quiet.test' });
    expect((one.data as Bag).note).toBe('Caddy writes no access log for this site, so there’s nothing to count. change_site_logging can add a log of ServerOS’s own to its config.');
    const container = await mcpCall(workspace, read, 'get_site_traffic', { machine: 'web-1', site: 'nginx-web.quiet.test' });
    expect((container.data as Bag).note).toBe('nginx in web writes no access log for this site, so there’s nothing to count. Turn on its access log in the container’s config.');

    const dry = await mcpCall(workspace, write, 'change_site_logging', { machine: 'web-1', site: 'caddy.quiet.test', action: 'start' });
    expect(dry.error, dry.text).toBe(false);
    expect((dry.data as Bag).applied).toBe(false);
    const first = await DaemonJob.query().where('kind', 'traffic_logging').get();
    expect(first).toHaveLength(1);
    expect(((first[0].command as Bag).job as Bag).apply).toBe(false);

    const wrong = await mcpCall(workspace, write, 'change_site_logging', { machine: 'web-1', site: 'caddy.quiet.test', action: 'start', confirm: 'caddy.any' });
    expect(wrong.error).toBe(true);
    const done = await mcpCall(workspace, write, 'change_site_logging', { machine: 'web-1', site: 'caddy.quiet.test', action: 'start', confirm: 'caddy.quiet.test' });
    expect(done.error, done.text).toBe(false);
    expect((done.data as Bag).applied).toBe(true);
    expect((await DaemonJob.query().where('kind', 'traffic_logging').latest('created_at').get()).some((j) => ((j.command as Bag).job as Bag).apply === true)).toBe(true);

    const refused = await mcpCall(workspace, write, 'change_site_logging', { machine: 'web-1', site: 'nginx-web.quiet.test', action: 'start' });
    expect(refused.error).toBe(true);
    expect(refused.text).toContain('container web');
    const readOnly = await mcpCall(workspace, read, 'change_site_logging', { machine: 'web-1', site: 'caddy.quiet.test', action: 'start' });
    expect(readOnly.error).toBe(true);
});
