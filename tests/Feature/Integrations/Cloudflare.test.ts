/** tests/Feature/Integrations/CloudflareTest.php */
import { beforeEach, expect, test } from 'vitest';
import { db } from '@/server/db';
import { Http } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { app } from '@/server/laravel/container';
import { Str } from '@/server/laravel/str';
import { Activity } from '@/server/models/Activity';
import { DaemonJob } from '@/server/models/DaemonJob';
import { Integration } from '@/server/models/Integration';
import { IntegrationDnsRecord } from '@/server/models/IntegrationDnsRecord';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { ActivityLine } from '@/server/support/Activity/ActivityLine';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { DomainResolver } from '@/server/support/Domains/DomainResolver';
import { CloudflareDns } from '@/server/support/Integrations/Cloudflare/CloudflareDns';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, mcpCall, mcpKey, type TestResponse } from '@tests/harness';
import { FakeCloudflare } from '@tests/Support/FakeCloudflare';
import { deferredOnly, finishJob } from './devnet.helpers';

type Row = Record<string, unknown>;

const owner = async (workspace: Workspace): Promise<User> => (await workspace.related<User>('owner'))!;

async function cflareSetup(ip = '203.0.113.7'): Promise<[Workspace, Machine, FakeCloudflare]> {
    config({ 'daemon.commands_enabled': true, 'daemon.gateway_internal_url': 'http://127.0.0.1:8090', 'daemon.gateway_secret': 'test-gateway-secret' });
    const cloudflare = FakeCloudflare.install();
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202) });
    app.instance(
        DomainResolver.KEY,
        new (class extends DomainResolver {
            override async addresses(): Promise<string[]> {
                return [];
            }
        })(),
    );

    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1', ip_address: ip });
    await machine.forceFill({ uid: Str.uuid(), last_seen_at: now(), daemon_version: '0.1.1-pre.40' }).save();

    return [workspace, machine, cloudflare];
}

async function cflareAccount(workspace: Workspace, label = 'Acme'): Promise<Integration> {
    return workspace.integrations().create({
        provider: 'cloudflare',
        label,
        credentials: { token: FakeCloudflare.TOKEN },
        fingerprint: Integration.fingerprintOf('cloudflare', { token: FakeCloudflare.TOKEN + label }),
        meta: { account: 'Acme', zones: 1 },
        status: Integration.CONNECTED,
        last_checked_at: now(),
    });
}

async function cflareConnect(workspace: Workspace, token = FakeCloudflare.TOKEN, as: User | null = null): Promise<TestResponse> {
    return actingAs(as ?? (await owner(workspace)))
        .from(workspace.url('/integrations'))
        .post(workspace.url('/integrations/connect/cloudflare'), { credentials: { token } });
}

/** A deploy of the app that worked, as the machine last ran it. */
async function cflareLive(machine: Machine, domains: string[], service = 'shop'): Promise<DaemonJob> {
    const workspace = await machine.related<Workspace>('workspace');
    return DaemonJob.query().create({
        id: Str.uuid(),
        machine_id: machine.id,
        user_id: (await owner(workspace)).id,
        kind: 'deploy',
        service,
        state: 'succeeded',
        log: [],
        finished_at: now(),
        command: { job: { type: 'deploy', service, repo: 'https://github.com/acme/shop.git', commit: 'a'.repeat(40), env: [], domains, port: 3000 } },
    });
}

/** Queues a deploy the way every path does, and returns it. */
async function cflareDeploy(machine: Machine, domains: string[], service = 'shop'): Promise<DaemonJob> {
    const workspace = await machine.related<Workspace>('workspace');
    return DaemonJobQueue.make().deploy(machine, await owner(workspace), {
        type: 'deploy',
        service,
        repo: 'https://github.com/acme/shop.git',
        commit: 'b'.repeat(40),
        env: {},
        domains,
        port: 3000,
        health: { path: '/', expected_status: 200, timeout_secs: 30, retries: 5 },
    });
}

async function cflareFinish(machine: Machine, job: DaemonJob, state = 'succeeded'): Promise<void> {
    await finishJob(String(machine.uid), { job_id: job.id, state });
}

/** The machine runs a container for each app, as its inventory says. */
async function cflareContainers(machine: Machine, apps: string[]): Promise<void> {
    await machine
        .forceFill({ inventory: { services: apps.map((a) => ({ key: `docker:serveros-${a}-abcdefabcdef`, name: `serveros-${a}-abcdefabcdef`, kind: 'container', status: 'running' })) } })
        .save();
}

async function cflareRemove(machine: Machine, appName: string): Promise<void> {
    const key = `docker:serveros-${appName}-abcdefabcdef`;
    const job = await DaemonJob.query().create({
        id: Str.uuid(),
        machine_id: machine.id,
        kind: 'service_remove',
        service: key,
        state: 'running',
        command: { job: { type: 'service_remove', service: key } },
        log: [],
    });
    await cflareFinish(machine, job);
}

async function cflareMember(workspace: Workspace, role: string): Promise<User> {
    const user = await UserFactory.new().create();
    await workspace.members().attach(user, { role });

    return user;
}

async function sentenceOf(action: string, first = false): Promise<string> {
    const query = Activity.query().where('action', action);
    return ActivityLine.sentence(first ? (await query.first())! : await query.sole());
}

beforeEach(() => {
    // Sleep::fake()
    app.instance('sleep', { usleep: () => undefined });
});

test('connecting Cloudflare checks the token, lists its zones and keeps the token encrypted', async () => {
    const [workspace, , cloudflare] = await cflareSetup();
    cloudflare.zone('example.com');
    cloudflare.zone('acme.dev');

    (await cflareConnect(workspace)).assertSessionHasNoErrors().assertRedirect();

    const integration = await Integration.query().sole();
    expect(integration.label).toBe('Acme');
    expect(integration.meta).toEqual({ account: 'Acme', zones: 2 });
    expect(integration.credential('token')).toBe(FakeCloudflare.TOKEN);
    expect(String((await db().selectFrom('integrations').select('credentials').executeTakeFirst())?.credentials)).not.toContain(FakeCloudflare.TOKEN);
    expect(cloudflare.called()).toEqual(['GET user/tokens/verify', 'GET zones']);
    expect(cloudflare.writes()).toEqual([]);
    for (const [request] of Http.recorded()) {
        expect(!request.url().includes('cloudflare.com') || request.hasHeader('Authorization', 'Bearer ' + FakeCloudflare.TOKEN)).toBe(true);
    }
    expect(await sentenceOf('integration.connect')).toBe((await owner(workspace)).name + ' connected Acme (Cloudflare)');

    const page = (await actingAs(await owner(workspace)).get(workspace.url('/integrations/' + integration.id))).assertOk();
    page.assertInertia((p) =>
        p
            .where('integration.summary', '2 zones')
            .where('integration.facts.0', { label: 'Account', value: 'Acme' })
            .has('provider.capabilities', 3),
    );
    expect(page.getContent()).not.toContain(FakeCloudflare.TOKEN);
});

test('a token Cloudflare turns down, or one that has expired, is never saved', async () => {
    const [workspace, , cloudflare] = await cflareSetup();

    (await cflareConnect(workspace, 'wrong-token-0123456789abcdef')).assertSessionHasErrors({
        'credentials.token': 'Cloudflare turned the token down. Check it’s copied in full and hasn’t been deleted.',
    });

    cloudflare.tokenStatus = 'expired';
    (await cflareConnect(workspace)).assertSessionHasErrors({ 'credentials.token': 'This token has expired. Make a new one in Cloudflare and connect it.' });

    expect(await Integration.query().count()).toBe(0);
});

test('more than one Cloudflare account can be connected', async () => {
    const [workspace, , cloudflare] = await cflareSetup();
    await cflareAccount(workspace, 'Agency');

    cloudflare.zone('example.com');

    (await cflareConnect(workspace)).assertSessionHasNoErrors();

    expect(await Integration.query().where('provider', 'cloudflare').pluck('label')).toEqual(['Agency', 'Acme']);
});

test('a domain matches the longest connected zone, for the apex, subdomains and wildcards', async () => {
    const [workspace, , cloudflare] = await cflareSetup();
    cloudflare.zone('example.com');
    cloudflare.zone('shop.example.com');
    cloudflare.zone('old.dev', 'pending');
    await cflareAccount(workspace);
    const dns = CloudflareDns.make();

    expect((await dns.zoneFor(workspace.id, 'example.com'))!.zone.name).toBe('example.com');
    expect((await dns.zoneFor(workspace.id, 'blog.example.com'))!.zone.name).toBe('example.com');
    expect((await dns.zoneFor(workspace.id, '*.example.com'))!.zone.name).toBe('example.com');
    expect((await dns.zoneFor(workspace.id, 'eu.shop.example.com'))!.zone.name).toBe('shop.example.com');
    expect(await dns.zoneFor(workspace.id, 'notexample.com')).toBeNull();
    expect(await dns.zoneFor(workspace.id, 'app.old.dev')).toBeNull();
    expect(await dns.zoneFor((await WorkspaceFactory.new().create()).id, 'example.com')).toBeNull();
    expect(cloudflare.called()).toEqual(['GET zones']);
});

test('a deploy with a domain in a connected zone adds an A record pointing at the machine, unproxied', async () => {
    const [workspace, machine, cloudflare] = await cflareSetup();
    cloudflare.zone('example.com');
    await cflareAccount(workspace);

    await cflareDeploy(machine, ['shop.example.com', '*.shop.example.com', 'shop.other.org']);

    const zone = cloudflare.zoneId('example.com');
    expect(cloudflare.writes()).toEqual([`POST zones/${zone}/dns_records`, `POST zones/${zone}/dns_records`]);
    expect(cloudflare.bodyOf('POST', `zones/${zone}/dns_records`)).toStrictEqual({
        type: 'A',
        name: '*.shop.example.com',
        content: '203.0.113.7',
        ttl: 1,
        proxied: false,
        comment: 'Managed by ServerOS',
    });
    expect(cloudflare.recordsNamed('shop.example.com')[0]).toMatchObject({ type: 'A', content: '203.0.113.7', proxied: false });

    const row = await IntegrationDnsRecord.query().where('hostname', 'shop.example.com').sole();
    expect({ service: row.service, type: row.type, content: row.content, proxied: row.proxied, created_record: row.created_record, status: row.status }).toStrictEqual({
        service: 'shop',
        type: 'A',
        content: '203.0.113.7',
        proxied: false,
        created_record: true,
        status: 'active',
    });
    expect(await IntegrationDnsRecord.query().count()).toBe(2);

    expect(await sentenceOf('app.dns_point', true)).toBe('ServerOS pointed shop.example.com at shop through Cloudflare on web-1');

    const before = cloudflare.calls.length;
    await cflareDeploy(machine, ['shop.example.com', '*.shop.example.com']);
    expect(cloudflare.calls.length).toBe(before);
});

test('a deploy with no connected Cloudflare account never calls Cloudflare', async () => {
    const [, machine, cloudflare] = await cflareSetup();

    await cflareDeploy(machine, ['shop.example.com']);

    expect(cloudflare.calls).toEqual([]);
    expect(await IntegrationDnsRecord.query().count()).toBe(0);
});

test('a record pointing somewhere else is taken over but never deleted, and one already pointing here is left as it is', async () => {
    const [workspace, machine, cloudflare] = await cflareSetup();
    cloudflare.zone('example.com');
    const old = cloudflare.record('example.com', 'A', 'shop.example.com', '198.51.100.9', true);
    const same = cloudflare.record('example.com', 'A', 'api.example.com', '203.0.113.7', true);
    await cflareAccount(workspace);
    const zone = cloudflare.zoneId('example.com');

    const deploy = await cflareDeploy(machine, ['shop.example.com', 'api.example.com']);
    await cflareFinish(machine, deploy);

    expect(cloudflare.writes()).toEqual([`PATCH zones/${zone}/dns_records/${old}`]);
    expect(cloudflare.bodyOf('PATCH', `zones/${zone}/dns_records/${old}`)).toStrictEqual({ content: '203.0.113.7', proxied: false });
    expect(await IntegrationDnsRecord.query().where('hostname', 'shop.example.com').value('created_record')).toBe(false);
    const api = await IntegrationDnsRecord.query().where('hostname', 'api.example.com').sole();
    expect({ record_id: api.record_id, created_record: api.created_record, proxied: api.proxied }).toStrictEqual({ record_id: same, created_record: false, proxied: true });

    await cflareContainers(machine, ['shop']);
    await cflareRemove(machine, 'shop');

    expect(cloudflare.called('DELETE')).toEqual([]);
    expect(cloudflare.recordsNamed('shop.example.com')).toHaveLength(1);
    expect(await IntegrationDnsRecord.query().count()).toBe(0);
    expect(await sentenceOf('app.dns_remove', true)).toBe('ServerOS stopped managing the Cloudflare record for api.example.com of shop on web-1');
});

test('a CNAME in the way, or several A records, is reported next to the domain instead of being changed', async () => {
    const [workspace, machine, cloudflare] = await cflareSetup();
    cloudflare.zone('example.com');
    cloudflare.record('example.com', 'CNAME', 'shop.example.com', 'shops.myshopify.com');
    cloudflare.record('example.com', 'A', 'www.example.com', '198.51.100.1');
    cloudflare.record('example.com', 'A', 'www.example.com', '198.51.100.2');
    await cflareAccount(workspace);

    await cflareDeploy(machine, ['shop.example.com', 'www.example.com']);

    expect(cloudflare.writes()).toEqual([]);
    const shop = await IntegrationDnsRecord.query().where('hostname', 'shop.example.com').sole();
    expect({ status: shop.status, error: shop.error }).toStrictEqual({
        status: 'failed',
        error: 'There’s already a CNAME record for shop.example.com at Cloudflare. Delete it there, then try again.',
    });
    expect(await IntegrationDnsRecord.query().where('hostname', 'www.example.com').value('error')).toBe('There are 2 A records for www.example.com at Cloudflare. Keep one there, then try again.');
});

test('a new domain moves the record over once the deploy works, deleting only the record ServerOS made', async () => {
    const [workspace, machine, cloudflare] = await cflareSetup();
    cloudflare.zone('example.com');
    await cflareAccount(workspace);
    const first = await cflareDeploy(machine, ['shop.example.com']);
    await cflareFinish(machine, first);
    const oldId = (await IntegrationDnsRecord.query().sole()).record_id;

    const move = await cflareDeploy(machine, ['store.example.com']);
    expect(((await IntegrationDnsRecord.query().pluck('hostname')) as string[]).sort()).toEqual(['shop.example.com', 'store.example.com']);

    await cflareFinish(machine, move);

    const zone = cloudflare.zoneId('example.com');
    expect(cloudflare.called('DELETE')).toEqual([`DELETE zones/${zone}/dns_records/${oldId}`]);
    expect(cloudflare.recordsNamed('shop.example.com')).toEqual([]);
    expect(await IntegrationDnsRecord.query().pluck('hostname')).toEqual(['store.example.com']);
    expect(await sentenceOf('app.dns_remove')).toBe('ServerOS removed the Cloudflare record for shop.example.com from shop on web-1');
});

test('a deploy that fails gives back the domain it was adding, and keeps the live one', async () => {
    const [workspace, machine, cloudflare] = await cflareSetup();
    cloudflare.zone('example.com');
    await cflareAccount(workspace);
    await cflareLive(machine, ['shop.example.com']);
    await CloudflareDns.make().point(machine, 'shop', ['shop.example.com']);

    const move = await cflareDeploy(machine, ['store.example.com']);
    await cflareFinish(machine, move, 'failed');

    expect(await IntegrationDnsRecord.query().pluck('hostname')).toEqual(['shop.example.com']);
    expect(cloudflare.recordsNamed('store.example.com')).toEqual([]);
    expect(cloudflare.recordsNamed('shop.example.com')).toHaveLength(1);
});

test('removing the app deletes the records ServerOS made for it, and nothing else in the zone', async () => {
    const [workspace, machine, cloudflare] = await cflareSetup();
    cloudflare.zone('example.com');
    const mail = cloudflare.record('example.com', 'A', 'mail.example.com', '198.51.100.30');
    await cflareAccount(workspace);
    await cflareLive(machine, ['shop.example.com']);
    await CloudflareDns.make().point(machine, 'shop', ['shop.example.com', '*.shop.example.com']);
    await CloudflareDns.make().point(machine, 'blog', ['blog.example.com']);

    await CloudflareDns.make().point(machine, 'preview', ['preview.example.com']);
    await cflareContainers(machine, ['shop', 'blog']);
    await cflareDeploy(machine, ['preview.example.com'], 'preview');

    await cflareRemove(machine, 'shop');

    expect(cloudflare.called('DELETE')).toHaveLength(2);
    expect(cloudflare.recordsNamed('mail.example.com')[0].id).toBe(mail);
    expect(cloudflare.recordsNamed('blog.example.com')).toHaveLength(1);
    expect(await IntegrationDnsRecord.query().orderBy('hostname').pluck('hostname')).toEqual(['blog.example.com', 'preview.example.com']);
});

test('the domain check knows a zone is in a connected account, and Point it here adds the record now', async () => {
    const [workspace, machine, cloudflare] = await cflareSetup();
    cloudflare.zone('example.com');
    await cflareAccount(workspace);
    const url = workspace.url() + '/machines/' + machine.id;
    const me = await owner(workspace);

    (await actingAs(me).postJson(url + '/domain-check', { domain: 'shop.example.com', wildcard: true })).assertOk().assertJson({
        status: 'missing',
        cloudflare: { account: 'Acme', zone: 'example.com', canPoint: true, forced: false, record: null },
        wildcard: { cloudflare: { zone: 'example.com', record: null } },
    });
    (await actingAs(me).postJson(url + '/domain-check', { domain: 'shop.other.org' })).assertOk().assertJson({ cloudflare: null });

    (await actingAs(me).postJson(url + '/domain-dns', { domain: 'https://Shop.example.com/', wildcard: true, service: 'shop', proxied: true })).assertOk().assertJson({
        domain: 'shop.example.com',
        cloudflare: { record: { status: 'active', type: 'A', content: '203.0.113.7', proxied: true, created: true, here: true } },
        wildcard: { cloudflare: { record: { hostname: '*.shop.example.com', proxied: true } } },
    });
    expect(cloudflare.recordsNamed('shop.example.com')[0].proxied).toBe(true);
    expect(await sentenceOf('app.dns_point', true)).toBe(me.name + ' pointed shop.example.com at shop through Cloudflare on web-1');

    (await actingAs(me).postJson(url + '/domain-dns', { domain: 'shop.other.org', service: 'shop' }))
        .assertUnprocessable()
        .assertJsonValidationErrors({ domain: 'shop.other.org isn’t in a connected Cloudflare account.' });
});

test('the proxied choice can be changed per domain, but a tunnel’s record stays proxied', async () => {
    const [workspace, machine, cloudflare] = await cflareSetup();
    cloudflare.zone('example.com');
    await cflareAccount(workspace);
    await cflareLive(machine, ['shop.example.com']);
    await CloudflareDns.make().point(machine, 'shop', ['shop.example.com']);
    const row = await IntegrationDnsRecord.query().sole();
    const url = workspace.url() + '/machines/' + machine.id + '/apps/shop/dns';
    const me = await owner(workspace);

    (await actingAs(me).patchJson(url, { hostname: 'shop.example.com', proxied: true })).assertOk().assertJson({ record: { proxied: true } });

    const zone = cloudflare.zoneId('example.com');
    expect(cloudflare.bodyOf('PATCH', `zones/${zone}/dns_records/${row.record_id}`)).toStrictEqual({ proxied: true });
    expect((await row.fresh())!.proxied).toBe(true);
    expect(await sentenceOf('app.dns_proxied')).toBe(me.name + ' turned on Cloudflare’s proxy for shop.example.com of shop on web-1');

    (await actingAs(me).patchJson(url, { hostname: 'nope.example.com', proxied: true })).assertNotFound();

    await machine
        .forceFill({ tunnel: { provider: 'cloudflare', tunnel_id: 'c0ffee00-1111-2222-3333-444455556666', state: 'connected', plain_http: true, since: now().toIso8601String() } })
        .save();
    await CloudflareDns.make().point((await machine.fresh())!, 'tunnelled', ['tunnel.example.com'], false);

    const tunnel = await IntegrationDnsRecord.query().where('hostname', 'tunnel.example.com').sole();
    expect({ type: tunnel.type, content: tunnel.content, proxied: tunnel.proxied }).toStrictEqual({
        type: 'CNAME',
        content: 'c0ffee00-1111-2222-3333-444455556666.cfargotunnel.com',
        proxied: true,
    });
    await cflareLive(machine, ['tunnel.example.com'], 'tunnelled');
    (await actingAs(me).patchJson(workspace.url() + '/machines/' + machine.id + '/apps/tunnelled/dns', { hostname: 'tunnel.example.com', proxied: false }))
        .assertUnprocessable()
        .assertJson({ error: 'Records for a Cloudflare Tunnel have to be proxied.' });
});

test('an app can purge Cloudflare’s cache after each deploy, and by hand from its page', async () => {
    const [workspace, machine, cloudflare] = await cflareSetup();
    cloudflare.zone('example.com');
    await cflareAccount(workspace);
    await cflareLive(machine, ['shop.example.com', '*.shop.example.com']);
    const url = workspace.url() + '/machines/' + machine.id + '/apps/shop';
    const me = await owner(workspace);

    const quiet = await cflareDeploy(machine, ['shop.example.com', '*.shop.example.com']);
    await cflareFinish(machine, quiet);
    expect(cloudflare.purges).toEqual([]);

    (await actingAs(me).putJson(url + '/purge', { on: true })).assertOk().assertJson({ purgeAfterDeploy: true });
    expect(CloudflareDns.purgesAfterDeploy((await machine.fresh())!, 'shop')).toBe(true);
    expect(await sentenceOf('app.cache_purge_setting')).toBe(me.name + ' turned on purging Cloudflare’s cache after each deploy of shop on web-1');

    const deploy = await cflareDeploy((await machine.fresh())!, ['shop.example.com', '*.shop.example.com']);
    await cflareFinish(machine, deploy);
    expect(cloudflare.purges).toEqual([{ zone: 'example.com', hosts: ['shop.example.com'] }]);
    expect(await CloudflareDns.lastPurge(machine, 'shop')).toMatchObject({ hosts: ['shop.example.com'], error: null, auto: true });

    const failed = await cflareDeploy((await machine.fresh())!, ['shop.example.com']);
    await cflareFinish(machine, failed, 'failed');
    expect(cloudflare.purges).toHaveLength(1);

    (await actingAs(me).postJson(url + '/purge')).assertOk().assertJson({ hosts: ['shop.example.com'], error: null });
    expect(cloudflare.purges).toHaveLength(2);
    expect(await sentenceOf('app.cache_purge')).toBe(me.name + ' purged Cloudflare’s cache for shop on web-1');

    await cflareLive(machine, ['blog.other.org'], 'blog');
    (await actingAs(me).postJson(workspace.url() + '/machines/' + machine.id + '/apps/blog/purge'))
        .assertUnprocessable()
        .assertJson({ error: 'None of blog’s domains are in a connected Cloudflare account.' });
});

test('a purge Cloudflare refuses says why', async () => {
    const [workspace, machine, cloudflare] = await cflareSetup();
    cloudflare.zone('example.com');
    await cflareAccount(workspace);
    await cflareLive(machine, ['shop.example.com']);
    cloudflare.failNext('POST', 'zones/' + cloudflare.zoneId('example.com') + '/purge_cache', 403, FakeCloudflare.error(10000, 'Authentication error'));

    (await actingAs(await owner(workspace)).postJson(workspace.url() + '/machines/' + machine.id + '/apps/shop/purge'))
        .assertUnprocessable()
        .assertJson({ error: 'Cloudflare says this token isn’t allowed to do that. Give it Zone Read, DNS Edit and Cache Purge for this zone.' });
    expect((await Integration.query().sole()).status).toBe('connected');
});

test('a failing call leaves the record failed with why, and a refused token marks the account', async () => {
    const [workspace, machine, cloudflare] = await cflareSetup();
    const zone = cloudflare.zone('example.com');
    const integration = await cflareAccount(workspace);
    cloudflare.failNext('POST', `zones/${zone}/dns_records`, 403, FakeCloudflare.error(10000, 'Authentication error'));

    await cflareDeploy(machine, ['shop.example.com']);

    const failed = await IntegrationDnsRecord.query().sole();
    expect({ status: failed.status, record_id: failed.record_id }).toStrictEqual({ status: 'failed', record_id: null });
    expect((await integration.fresh())!.status).toBe('connected');

    await CloudflareDns.make().point(machine, 'shop', ['shop.example.com']);
    expect((await IntegrationDnsRecord.query().sole()).status).toBe('active');

    cloudflare.failNext('PATCH', `zones/${zone}/dns_records/` + (await IntegrationDnsRecord.query().sole()).record_id, 401, FakeCloudflare.error(1000, 'Invalid API Token'));
    await CloudflareDns.make().point(machine, 'shop', ['shop.example.com'], true);
    expect((await integration.fresh())!.status).toBe('failing');
});

test('a machine with no public address can’t be pointed at, and says so', async () => {
    const [workspace, machine, cloudflare] = await cflareSetup('10.0.0.5');
    cloudflare.zone('example.com');
    await cflareAccount(workspace);

    await cflareDeploy(machine, ['shop.example.com']);

    expect(cloudflare.writes()).toEqual([]);
    expect((await IntegrationDnsRecord.query().sole()).error).toBe('ServerOS doesn’t know a public address for web-1 to point shop.example.com at.');
});

test('only the Compose web container gets the last successful deploy’s domain and Cloudflare controls', async () => {
    const [workspace, machine, cloudflare] = await cflareSetup();
    cloudflare.zone('example.com');
    await cflareAccount(workspace);
    const live = await cflareLive(machine, ['demo.example.com'], 'demo');
    await live.forceFill({ command: { job: { ...(live.command as { job: Row }).job, compose_file: 'compose.yaml', https: false } }, created_at: now().subMinute() }).save();
    const failed = await cflareLive(machine, ['failed.example.com'], 'demo');
    await failed.forceFill({ state: 'failed', command: { job: { ...(failed.command as { job: Row }).job, compose_file: 'compose.yaml', port: 9000 } } }).save();
    await CloudflareDns.make().point(machine, 'demo', ['demo.example.com']);
    const container = (name: string, ports: number[]) => ({
        key: `docker:${name}`, name: `serveros-demo-${name}-1`, kind: 'container', manager: 'compose', status: 'running', ports, details: { compose_project: 'serveros-demo' },
    });
    await machine.forceFill({ inventory: { services: [container('worker', [9000]), container('web', [8080, 3000])] } }).save();
    const me = await owner(workspace);
    const url = workspace.url() + '/machines/' + machine.id + '/services/';
    const page = (await actingAs(me).get(url + 'docker:web')).assertOk();
    page.assertInertia((p) => p.where('app', null).where('composeDomain', { service: 'demo', domains: ['demo.example.com'], port: 3000, https: false }));
    const props = (await deferredOnly(me, url + 'docker:web', page)).cloudflare as Row;
    expect((props.domains as Row[])[0]).toMatchObject({ hostname: 'demo.example.com', record: { here: true } });
    (await actingAs(me).get(url + 'app:demo')).assertInertia((p) => p.where('service.key', 'docker:web').where('composeDomain.service', 'demo'));
    (await actingAs(me).get(url + 'docker:worker')).assertInertia((p) => p.where('composeDomain', null).where('cloudflare', null));
    await live.forceFill({ state: 'failed' }).save();
    (await actingAs(me).get(url + 'docker:web')).assertInertia((p) => p.where('composeDomain', null).where('cloudflare', null));
});

test('the service page shows each domain’s record and the purge setting', async () => {
    const [workspace, machine, cloudflare] = await cflareSetup();
    cloudflare.zone('example.com');
    await cflareAccount(workspace);
    await cflareLive(machine, ['shop.example.com', 'shop.other.org']);
    await CloudflareDns.make().point(machine, 'shop', ['shop.example.com']);
    await machine
        .forceFill({ inventory: { services: [{ key: 'docker:serveros-shop-abcdefabcdef', name: 'serveros-shop-abcdefabcdef', kind: 'container', app: 'shop', status: 'running', managed: true }] } })
        .save();
    const me = await owner(workspace);
    const url = workspace.url() + '/machines/' + machine.id + '/services/app:shop';

    const page = (await actingAs(me).get(url)).assertOk();
    const props = (await deferredOnly(me, url, page)).cloudflare as Row;

    const domains = props.domains as Row[];
    expect(domains[0]).toMatchObject({ hostname: 'shop.example.com', account: 'Acme', zone: 'example.com' });
    expect(domains[0].record).toMatchObject({ status: 'active', type: 'A', proxied: false, here: true });
    expect(domains[1]).toStrictEqual({ hostname: 'shop.other.org', account: null, zone: null, record: null });
    expect(props.canPurge).toBe(true);
    expect(props.purgeAfterDeploy).toBe(false);
});

test('the account page lists its zones with the records ServerOS keeps in each', async () => {
    const [workspace, machine, cloudflare] = await cflareSetup();
    cloudflare.zone('example.com');
    cloudflare.zone('acme.dev');
    const integration = await cflareAccount(workspace);
    await CloudflareDns.make().point(machine, 'shop', ['shop.example.com', 'www.example.com']);
    const me = await owner(workspace);
    const url = workspace.url('/integrations/' + integration.id);

    const page = (await actingAs(me).get(url)).assertOk();
    page.assertInertia((p) => p.where('integration.facts.2', { label: 'Records ServerOS manages', value: '2' }));
    const props = (await deferredOnly(me, url, page)).cloudflare as Row;

    expect(props.zones).toStrictEqual([
        { id: cloudflare.zoneId('acme.dev'), name: 'acme.dev', status: 'active', managed: 0 },
        { id: cloudflare.zoneId('example.com'), name: 'example.com', status: 'active', managed: 2 },
    ]);
    expect((props.records as Row[])[0]).toMatchObject({ hostname: 'shop.example.com', type: 'A', content: '203.0.113.7', proxied: false, app: 'shop', machine: 'web-1' });
    expect(props.error).toBeNull();
});

test('disconnecting says which records stop being managed, and leaves them at Cloudflare', async () => {
    const [workspace, machine, cloudflare] = await cflareSetup();
    cloudflare.zone('example.com');
    const integration = await cflareAccount(workspace);
    await CloudflareDns.make().point(machine, 'shop', ['shop.example.com']);
    const me = await owner(workspace);

    (await actingAs(me).get(workspace.url('/integrations/' + integration.id))).assertInertia((page) =>
        page.where('dependents', ['1 DNS record stops being kept pointed at its machine. It stays at Cloudflare.']),
    );

    (await actingAs(me).delete(workspace.url('/integrations/' + integration.id), { confirm: 'Acme' })).assertRedirect();

    expect(await IntegrationDnsRecord.query().count()).toBe(0);
    expect(cloudflare.called('DELETE')).toEqual([]);
    expect(cloudflare.recordsNamed('shop.example.com')).toHaveLength(1);
});

test('only people who manage machines can point, proxy and purge, and only in their own workspace', async () => {
    const [workspace, machine, cloudflare] = await cflareSetup();
    cloudflare.zone('example.com');
    await cflareAccount(workspace);
    await cflareLive(machine, ['shop.example.com']);
    await CloudflareDns.make().point(machine, 'shop', ['shop.example.com']);
    const viewer = await cflareMember(workspace, 'viewer');
    const url = workspace.url() + '/machines/' + machine.id;

    (await actingAs(viewer).postJson(url + '/domain-dns', { domain: 'shop.example.com', service: 'shop' })).assertForbidden();
    (await actingAs(viewer).patchJson(url + '/apps/shop/dns', { hostname: 'shop.example.com', proxied: true })).assertForbidden();
    (await actingAs(viewer).postJson(url + '/apps/shop/purge')).assertForbidden();
    (await actingAs(viewer).putJson(url + '/apps/shop/purge', { on: true })).assertForbidden();

    const other = await WorkspaceFactory.new().create();
    (await actingAs(await owner(other)).postJson(other.url() + '/machines/' + machine.id + '/domain-dns', { domain: 'shop.example.com', service: 'shop' })).assertNotFound();

    expect(cloudflare.writes()).toHaveLength(1);
    expect(cloudflare.purges).toEqual([]);
});

test('the Integrations page offers Cloudflare to connect, and keeps tunnels in the Connected list', async () => {
    const [workspace, machine, cloudflare] = await cflareSetup();
    cloudflare.zone('example.com');
    await machine.forceFill({ tunnel: { provider: 'cloudflare', tunnel_id: 'x', state: 'connected', plain_http: true, since: now().toIso8601String() } }).save();
    const me = await owner(workspace);

    let props = (await actingAs(me).get(workspace.url('/integrations'))).assertOk().inertiaProps() as Row;
    const row = (props.integrations as Row[]).find((r) => r.key === 'cloudflare')!;
    expect(row.action).toStrictEqual({ label: 'Connect', connect: 'cloudflare' });
    expect(row.connected).toBe(true);
    expect(row.description).toBe('Points your apps’ domains at their machines and purges the cache after each deploy.');
    expect((props.connections as Row[]).find((r) => r.key === 'cloudflare')).toMatchObject({ name: 'Cloudflare', detail: 'Tunnel on web-1' });
    expect((((props.providers as Row).cloudflare as Row).fields as Row[])[0].link).toBe('https://dash.cloudflare.com/profile/api-tokens');

    const integration = await cflareAccount(workspace);
    props = (await actingAs(me).get(workspace.url('/integrations'))).inertiaProps() as Row;
    expect((props.integrations as Row[]).find((r) => r.key === 'cloudflare')!.action).toStrictEqual({
        label: 'Manage',
        connect: 'cloudflare',
        accounts: [{ id: integration.id, label: 'Acme', href: '/integrations/' + integration.id }],
    });
    expect((props.connections as Row[]).find((r) => r.key === 'integration-' + integration.id)).toMatchObject({ name: 'Acme', detail: '1 zone', logo: 'cloudflare' });
    expect((props.connections as Row[]).find((r) => r.key === 'cloudflare')).toMatchObject({ detail: 'Tunnel on web-1' });
});

test('over MCP, check_domain says Cloudflare handles it and set_app_domain points the new domain', async () => {
    const [workspace, machine, cloudflare] = await cflareSetup();
    cloudflare.zone('example.com');
    await cflareAccount(workspace);
    await cflareLive(machine, ['old.example.com']);
    const key = await mcpKey(workspace);

    const check = await mcpCall(workspace, key, 'check_domain', { machine: 'web-1', domain: 'shop.example.com' });
    expect(check.error, check.text).toBe(false);
    expect((check.data as Row).cloudflare).toMatchObject({ account: 'Acme', zone: 'example.com', record: null });
    expect((check.data as Row).advice).toBe('shop.example.com is in the Cloudflare account Acme connected to this workspace: ServerOS points it at web-1 itself as the app deploys.');

    const moved = await mcpCall(workspace, key, 'set_app_domain', { machine: 'web-1', app: 'shop', domain: 'shop.example.com' });

    expect(moved.error, moved.text).toBe(false);
    expect(cloudflare.recordsNamed('shop.example.com')[0]).toMatchObject({ type: 'A', content: '203.0.113.7' });
    expect((await IntegrationDnsRecord.query().sole()).service).toBe('shop');
});
