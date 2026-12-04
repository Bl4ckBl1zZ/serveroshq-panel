/** tests/Feature/MachineTunnelTest.php */
import { expect, test } from 'vitest';
import { GLOBAL_MIDDLEWARE } from '@/server/http/middleware';
import { trustCloudflare } from '@/server/http/middleware/app/TrustCloudflare';
import { Request } from '@/server/http/Request';
import { response } from '@/server/http/responses';
import { type ClientRequest, Http } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { Activity } from '@/server/models/Activity';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { DomainCheck } from '@/server/support/Domains/DomainCheck';
import { DomainResolver } from '@/server/support/Domains/DomainResolver';
import { AddressCheck } from '@/server/support/Install/AddressCheck';
import { CloudflareTunnel } from '@/server/support/Machines/CloudflareTunnel';
import { MachineFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, get, getJson, postJson, matchArray } from '@tests/harness';

const TUNNEL_ID = '6ff42ae2-765d-4adf-8112-31c55c1551ef';

type Bag = Record<string, unknown>;

function tunnelToken(id = TUNNEL_ID): string {
    return Buffer.from(JSON.stringify({ a: 'b4ab0c1d2e3f40516273849506a7b8c9', t: id, s: Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64') })).toString('base64');
}

async function tunnelMachine(daemon = '0.1.1-pre.37'): Promise<[Workspace, Machine, string]> {
    config({
        'serveros.edition': 'self-hosted',
        'daemon.commands_enabled': true,
        'daemon.gateway_internal_url': 'http://127.0.0.1:8090',
        'daemon.gateway_secret': 'test-gateway-secret',
        'daemon.tunnel_since': '0.1.1-pre.37',
    });
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202) });

    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1', ip_address: '203.0.113.7' });
    await machine.forceFill({ uid: crypto.randomUUID(), last_seen_at: now(), daemon_version: daemon }).save();

    return [workspace, machine, `${workspace.url()}/machines/${machine.id}`];
}

function tunnelJobsSent(): Bag[] {
    return Http.recorded()
        .map(([request]) => request as ClientRequest)
        .filter((r) => r.url().endsWith('/commands'))
        .map((r) => ((r.data() as { command: { job: Bag } }).command.job));
}

async function finishTunnelJob(machine: Machine, job: DaemonJob, state: string, result: Bag = {}): Promise<void> {
    (
        await postJson(
            '/api/gateway/machines/' + machine.uid + '/ingest',
            { envelopes: [{ v: 1, kind: 'job_update', payload: { job_id: job.id, state, result } }] },
            { 'X-Gateway-Secret': 'test-gateway-secret' },
        )
    ).assertOk();
}

const owner = async (workspace: Workspace): Promise<User> => (await workspace.owner())!;

const base64 = (s: string): string => Buffer.from(s).toString('base64');

test('a tunnel token gives up its tunnel id, and anything else doesn’t', () => {
    expect(CloudflareTunnel.tunnelId(tunnelToken())).toBe(TUNNEL_ID);
    expect(CloudflareTunnel.tunnelId(tunnelToken().replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''))).toBe(TUNNEL_ID);
    expect(CloudflareTunnel.tunnelId('not a token')).toBeNull();
    expect(CloudflareTunnel.tunnelId(base64('{"a":"x","t":"not-a-uuid","s":"y"}'))).toBeNull();
    expect(CloudflareTunnel.tunnelId(base64('{"t":"' + TUNNEL_ID + '"}'))).toBeNull();
});

test('connecting a tunnel sends the token to the machine and records who did it', async () => {
    const [workspace, , url] = await tunnelMachine();
    const token = tunnelToken();

    const jobId = (await actingAs(await owner(workspace)).postJson(`${url}/tunnel`, { token })).assertAccepted().json('jobId');

    expect(tunnelJobsSent()).toStrictEqual([{ type: 'tunnel', action: 'up', token }]);
    expect((await Activity.query().where('action', 'machine.tunnel').first())!.meta).toStrictEqual({ action: 'up' });

    (await getJson(`${url}/tunnel/${String(jobId)}`)).assertOk().assertJson({ state: 'queued', tunnel: null });
    (await postJson(`${url}/tunnel`, { token })).assertStatus(409);
});

test('the whole install command works as well as the token', async () => {
    const [workspace, , url] = await tunnelMachine();
    const token = tunnelToken();

    (await actingAs(await owner(workspace)).postJson(`${url}/tunnel`, { token: `sudo cloudflared service install ${token}\n` })).assertAccepted();

    expect(tunnelJobsSent()[0]!.token).toBe(token);
});

test('a token that isn’t one, an old daemon and the cloud edition are turned away', async () => {
    let [workspace, , url] = await tunnelMachine();
    (await actingAs(await owner(workspace)).postJson(`${url}/tunnel`, { token: 'hunter2' })).assertStatus(422).assertJsonValidationErrors('token');

    [workspace, , url] = await tunnelMachine('0.1.1-pre.36');
    expect(String((await actingAs(await owner(workspace)).postJson(`${url}/tunnel`, { token: tunnelToken() })).assertStatus(409).json('error'))).toContain('0.1.1-pre.37');

    [workspace, , url] = await tunnelMachine();
    config({ 'serveros.edition': 'cloud' });
    // Laravel's routes keep the domains they booted with, so PHP's request reaches the controller's
    // edition check; the port's router follows the edition, so ask the Cloud address.
    url = `${workspace.url()}/machines/${url.split('/machines/')[1]}`;
    (await actingAs(await owner(workspace)).postJson(`${url}/tunnel`, { token: tunnelToken() })).assertNotFound();

    expect(tunnelJobsSent()).toStrictEqual([]);
});

test('when the machine has it running, the panel keeps the tunnel and forgets the token', async () => {
    const [workspace, machine, url] = await tunnelMachine();
    const jobId = (await actingAs(await owner(workspace)).postJson(`${url}/tunnel`, { token: tunnelToken() })).json('jobId');
    const job = await DaemonJob.query().findOrFail(String(jobId));

    await finishTunnelJob(machine, job, 'succeeded', { tunnel: { state: 'connected', tunnel_id: TUNNEL_ID, proxy: 'caddy', plain_http: true } });

    const fresh = (await machine.fresh())!;
    expect(fresh.tunnel).toMatchObject({ provider: 'cloudflare', tunnel_id: TUNNEL_ID, state: 'connected', plain_http: true });
    expect(((await job.fresh())!.command as { job: Bag }).job).toStrictEqual({ type: 'tunnel', action: 'up' });
    expect(CloudflareTunnel.target(fresh)).toBe(TUNNEL_ID + '.cfargotunnel.com');

    const settings = (await get(`${url}/settings`)).assertOk().inertiaProps('tunnel');
    expect(settings).toMatchObject({ supported: true, target: TUNNEL_ID + '.cfargotunnel.com', changing: null });
});

test('a failed connection keeps no tunnel but still forgets the token', async () => {
    const [workspace, machine, url] = await tunnelMachine();
    const job = await DaemonJob.query().findOrFail(String((await actingAs(await owner(workspace)).postJson(`${url}/tunnel`, { token: tunnelToken() })).json('jobId')));

    await finishTunnelJob(machine, job, 'failed');

    expect((await machine.fresh())!.tunnel).toBeNull();
    expect(((await job.fresh())!.command as { job: Bag }).job).not.toHaveProperty('token');
});

test('taking the tunnel off sends down and clears it once the machine is done', async () => {
    const [workspace, machine, url] = await tunnelMachine();
    await machine.forceFill({ tunnel: { provider: 'cloudflare', tunnel_id: TUNNEL_ID, state: 'connected', plain_http: true, since: now().toIso8601String() } }).save();

    const job = await DaemonJob.query().findOrFail(String((await actingAs(await owner(workspace)).deleteJson(`${url}/tunnel`)).assertAccepted().json('jobId')));
    expect(tunnelJobsSent()).toStrictEqual([{ type: 'tunnel', action: 'down' }]);

    await finishTunnelJob(machine, job, 'succeeded', { tunnel: { state: 'removed', tunnel_id: null, proxy: 'caddy', plain_http: false } });

    expect((await machine.fresh())!.tunnel).toBeNull();
});

test('the settings page only offers a tunnel on self-hosted installs', async () => {
    const [workspace, , url] = await tunnelMachine();
    expect((await actingAs(await owner(workspace)).get(`${url}/settings`)).assertOk().inertiaProps('tunnel')).not.toBeNull();

    config({ 'serveros.edition': 'cloud' });
    // The address the machine page has on Cloud, as Laravel's routes booted with.
    const cloudUrl = `${workspace.url()}/machines/${url.split('/machines/')[1]}`;
    expect((await get(`${cloudUrl}/settings`)).assertOk().inertiaProps('tunnel')).toBeNull();
});

test('behind a tunnel, an app’s domain on Cloudflare is ready, and the record to add is a CNAME to the tunnel', async () => {
    const [, machine] = await tunnelMachine();
    await machine.forceFill({ tunnel: { provider: 'cloudflare', tunnel_id: TUNNEL_ID, state: 'connected', plain_http: true, since: now().toIso8601String() } }).save();
    const resolver = new (class extends DomainResolver {
        override async addresses(host: string): Promise<string[]> {
            return host.startsWith('shop.') ? ['104.21.10.20'] : [];
        }
    })();
    const check = new DomainCheck(resolver);

    expect(await check.check(machine, 'shop.example.com')).toMatchObject({ status: 'ready', expected: TUNNEL_ID + '.cfargotunnel.com' });
    matchArray(await check.check(machine, 'blog.example.com'), {
        status: 'missing',
        record: { type: 'CNAME', name: 'blog.example.com', value: TUNNEL_ID + '.cfargotunnel.com' },
    });

    await machine.forceFill({ tunnel: null }).save();
    expect((await check.check(machine, 'shop.example.com')).status).toBe('proxied');
});

test('behind a tunnel, the panel believes cloudflared about who’s visiting, and only then', async () => {
    const request = (): Request =>
        new Request('http://panel.example.com/', {
            method: 'GET',
            ip: '172.18.0.9',
            headers: { 'CF-Connecting-IP': '198.51.100.23', 'X-Forwarded-Proto': 'https' },
        });
    const seen = async (r: Request): Promise<string> => {
        const res = await trustCloudflare(r, async (req) => response((req.secure() ? 'https ' : 'http ') + req.ip()));
        return String(res.body);
    };

    expect(await seen(request())).toBe('http 172.18.0.9');

    config({ 'serveros.tunnel': 'cloudflare' });
    expect(await seen(request())).toBe('https 198.51.100.23');
});

test('the visitor’s address and HTTPS are settled before anything else runs, the installer’s redirect too', () => {
    const global = GLOBAL_MIDDLEWARE as readonly string[];

    expect(global.indexOf('App\\Http\\Middleware\\TrustCloudflare')).toBeGreaterThanOrEqual(0);
    expect(global.indexOf('App\\Http\\Middleware\\TrustCloudflare')).toBeLessThan(global.indexOf('App\\Http\\Middleware\\SendToInstaller'));
    expect(global.indexOf('App\\Http\\Middleware\\SendToInstaller')).toBeLessThan(global.indexOf('App\\Http\\Middleware\\ResolveCustomDomain'));
});

test('the installer’s address step checks the tunnel and the gateway’s own name', async () => {
    config({ 'serveros.tunnel': 'cloudflare', 'daemon.gateway_host': 'gateway.example.com:8443' });
    const request = new Request('https://example.com/install');
    const dns: Record<string, string[]> = { 'example.com': ['104.21.10.20'], 'gateway.example.com': ['203.0.113.7'] };
    const check = (records: Record<string, string[]>) => new AddressCheck((host) => records[host] ?? (host.startsWith('serveros-check-') ? ['104.21.10.20'] : []));

    let result = await check(dns).check('example.com', request);
    expect(result.status).toBe('ok');
    expect(result.lines.at(-1)!.text).toContain('gateway.example.com (203.0.113.7)');

    result = await check({ ...dns, 'gateway.example.com': ['172.67.1.1'] }).check('example.com', request);
    expect(result.status).toBe('fail');
    expect(result.lines.at(-1)!.text).toContain('DNS only');

    config({ 'daemon.gateway_host': 'panel.example.com:8443' });
    result = await check({ 'panel.example.com': ['104.21.10.20'] }).check('panel.example.com', new Request('https://panel.example.com/install'));
    expect(result.status).toBe('fail');
    const text = result.lines.map((line) => line.text).join(' ');
    expect(text).toContain('SERVEROS_GATEWAY_HOST');
    expect(text).not.toContain('*.panel.example.com');
});
