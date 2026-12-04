/** tests/Feature/ReverseProxyChoiceTest.php */
import crypto from 'node:crypto';
import { beforeEach, expect, test } from 'vitest';
import { now } from '@/server/laravel/clock';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { Workspace } from '@/server/models/Workspace';
import { DeployFailure } from '@/server/support/Deploys/DeployFailure';
import { MachineFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, pestTest, postJson } from '@tests/harness';
import { fakeGateway, lastSentJob as queuedDeploy, ownerOf } from './AppsDeploy.helpers';

const GATEWAY = { 'X-Gateway-Secret': 'test-gateway-secret' };

beforeEach(() => {
    fakeGateway({}, { 'daemon.proxy_choice_since': '0.1.1-pre.40' });
});

async function proxyMachine(version = '0.1.1-pre.40', proxy: string | null = 'caddy'): Promise<[Workspace, Machine, string]> {
    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1', ip_address: '203.0.113.7' });
    await machine
        .forceFill({
            uid: crypto.randomUUID(),
            certificate_serial: crypto.randomBytes(6).toString('hex'),
            last_seen_at: now(),
            daemon_version: version,
            proxy,
            facts: { docker_version: '27.0.1' },
        })
        .save();

    return [workspace, machine, `${workspace.url()}/machines/${machine.id}`];
}

const WEB_PORTS_HELD = [
    { proto: 'tcp', address: '0.0.0.0', port: 80, pid: 2482, exe: '/usr/bin/docker-proxy' },
    { proto: 'tcp', address: '0.0.0.0', port: 443, pid: 2495, exe: '/usr/bin/docker-proxy' },
];

test('the daemon says which reverse proxy the machine uses when it connects', async () => {
    const [, machine] = await proxyMachine(undefined, null);
    const hello = async (extra: Record<string, unknown>) =>
        (
            await postJson(
                '/api/gateway/hello',
                {
                    serial: machine.certificate_serial,
                    hello: { machine_id: machine.uid, daemon_version: '0.1.1-pre.40', supported_majors: [1], facts: { hostname: 'web-1' }, ...extra },
                },
                GATEWAY,
            )
        ).assertOk();

    await hello({ proxy: 'nginx' });
    expect((await machine.fresh())!.proxy).toBe('nginx');

    await hello({});
    expect((await machine.fresh())!.proxy).toBe('nginx');

    await hello({ proxy: 'none' });
    expect((await machine.fresh())!.proxy).toBe('none');

    await hello({});
    expect((await machine.fresh())!.proxy).toBe('none');

    (
        await postJson(
            '/api/gateway/hello',
            { serial: machine.certificate_serial, hello: { machine_id: machine.uid, daemon_version: '0.1.1-pre.40', supported_majors: [1], facts: [], proxy: 'lighttpd' } },
            GATEWAY,
        )
    ).assertUnprocessable();
});

pestTest('a deploy can move the machine to another reverse proxy', [['nginx'], ['apache'], ['traefik']], async (proxy: string) => {
    const [workspace, , url] = await proxyMachine();

    (await actingAs(await ownerOf(workspace)).postJson(`${url}/deploy`, { template: 'uptime-kuma', service: 'status', domain: 'status.acme.io', proxy })).assertAccepted();

    expect(queuedDeploy()).toMatchObject({ domains: ['status.acme.io'], proxy });
});

test('picking the proxy the machine already uses, or deploying without a domain, leaves the proxy alone', async () => {
    const [workspace, , url] = await proxyMachine(undefined, 'nginx');
    const owner = await ownerOf(workspace);

    (await actingAs(owner).postJson(`${url}/deploy`, { template: 'uptime-kuma', service: 'status', domain: 'status.acme.io', proxy: 'nginx' })).assertAccepted();
    expect(queuedDeploy()).not.toHaveProperty('proxy');

    (await actingAs(owner).postJson(`${url}/deploy`, { template: 'uptime-kuma', service: 'status2', proxy: 'traefik' })).assertAccepted();
    expect(queuedDeploy()).not.toHaveProperty('proxy');
});

test('a machine that never said which proxy it uses is on Caddy', async () => {
    const [workspace, , url] = await proxyMachine(undefined, null);

    (await actingAs(await ownerOf(workspace)).postJson(`${url}/deploy`, { template: 'uptime-kuma', service: 'status', domain: 'status.acme.io', proxy: 'caddy' })).assertAccepted();

    expect(queuedDeploy()).not.toHaveProperty('proxy');
});

test('an older daemon can’t switch proxy, and only the four proxies can be picked', async () => {
    let [workspace, , url] = await proxyMachine('0.1.1-pre.39');

    (await actingAs(await ownerOf(workspace)).postJson(`${url}/deploy`, { template: 'uptime-kuma', service: 'status', domain: 'status.acme.io', proxy: 'nginx' }))
        .assertUnprocessable()
        .assertJsonValidationErrors({ proxy: 'too old to switch reverse proxy' });

    [workspace, , url] = await proxyMachine();
    (await actingAs(await ownerOf(workspace)).postJson(`${url}/deploy`, { template: 'uptime-kuma', service: 'status', domain: 'status.acme.io', proxy: 'lighttpd' }))
        .assertUnprocessable()
        .assertJsonValidationErrors(['proxy']);

    expect(queuedDeploy()).toBeNull();
});

test('the deploy dialog is told the machine’s proxy and whether it can switch', async () => {
    let [workspace, , url] = await proxyMachine(undefined, 'apache');

    (await actingAs(await ownerOf(workspace)).getJson(`${url}/deploy/taken`)).assertOk().assertJson({ proxy: 'apache', canChooseProxy: true });

    [workspace, , url] = await proxyMachine('0.1.1-pre.39', null);
    (await actingAs(await ownerOf(workspace)).getJson(`${url}/deploy/taken`)).assertOk().assertJson({ proxy: null, canChooseProxy: false });
});

test('a finished deploy records the proxy the machine ended up on', async () => {
    const [, machine] = await proxyMachine();
    let job = await DaemonJob.query().create({
        id: crypto.randomUUID(),
        machine_id: machine.id,
        kind: 'deploy',
        service: 'status',
        state: 'running',
        log: [],
        command: { job: { type: 'deploy', service: 'status', proxy: 'traefik' } },
    });

    (
        await postJson(
            `/api/gateway/machines/${machine.uid}/ingest`,
            { envelopes: [{ v: 1, kind: 'job_update', payload: { job_id: job.id, state: 'succeeded', result: { service: 'status', proxy: 'traefik' } } }] },
            GATEWAY,
        )
    ).assertOk();

    expect((await machine.fresh())!.proxy).toBe('traefik');

    job = await DaemonJob.query().create({
        id: crypto.randomUUID(),
        machine_id: machine.id,
        kind: 'deploy',
        service: 'mail',
        state: 'running',
        log: [],
        command: { job: { type: 'deploy', service: 'mail', proxy: 'none' } },
    });
    (
        await postJson(
            `/api/gateway/machines/${machine.uid}/ingest`,
            { envelopes: [{ v: 1, kind: 'job_update', payload: { job_id: job.id, state: 'succeeded', result: { service: 'mail', proxy: 'none' } } }] },
            GATEWAY,
        )
    ).assertOk();

    expect((await machine.fresh())!.proxy).toBe('none');
});

test('an older daemon cannot deploy without a reverse proxy', async () => {
    const [workspace, , url] = await proxyMachine('0.1.1-pre.51');

    (await actingAs(await ownerOf(workspace)).postJson(`${url}/deploy`, { template: 'uptime-kuma', service: 'status', domain: 'status.acme.io', proxy: 'none' }))
        .assertUnprocessable()
        .assertJsonValidationErrors({ proxy: 'too old to deploy without a reverse proxy' });

    expect(queuedDeploy()).toBeNull();
});

test('none deploys the app and leaves the proxy that already has ports 80 and 443', async () => {
    const [workspace, machine, url] = await proxyMachine('0.1.1-pre.52');
    await machine.forceFill({ inventory: { listeners: WEB_PORTS_HELD } }).save();

    (await actingAs(await ownerOf(workspace)).postJson(`${url}/deploy`, { template: 'stalwart', service: 'mail', domain: 'mail.acme.io', port: 8050, proxy: 'none' })).assertAccepted();

    expect(queuedDeploy()).toMatchObject({ domains: ['mail.acme.io'], proxy: 'none' });
});

test('a free address with no reverse proxy is queued, and the default proxy is still refused', async () => {
    const [workspace, machine, url] = await proxyMachine('0.1.1-pre.52');
    const owner = await ownerOf(workspace);
    await machine.forceFill({ inventory: { listeners: WEB_PORTS_HELD } }).save();

    (await actingAs(owner).postJson(`${url}/deploy`, { template: 'docker-image', service: 'api', build: { image: 'ghcr.io/acme/api:1.4' }, proxy: 'none' }))
        .assertAccepted()
        .assertJsonPath('domain', 'api.203-0-113-7.sslip.io');

    expect(queuedDeploy()).toMatchObject({ domains: ['api.203-0-113-7.sslip.io'], proxy: 'none' });
    expect(queuedDeploy()).not.toHaveProperty('https');

    (await actingAs(owner).postJson(`${url}/deploy`, { template: 'docker-image', service: 'api2', build: { image: 'ghcr.io/acme/api:1.4' } }))
        .assertUnprocessable()
        .assertJsonValidationErrors({ proxy: 'docker-proxy is using port 80' });

    expect(queuedDeploy()).toMatchObject({ proxy: 'none' });
});

test('a taken web port blocks provisioning a proxy and says what holds it', async () => {
    const [workspace, machine, url] = await proxyMachine('0.1.1-pre.52');
    const owner = await ownerOf(workspace);
    await machine.forceFill({ inventory: { listeners: [WEB_PORTS_HELD[0]] } }).save();

    (await actingAs(owner).postJson(`${url}/deploy`, { template: 'stalwart', service: 'mail', domain: 'mail.acme.io', port: 8050, proxy: 'caddy' }))
        .assertUnprocessable()
        .assertJsonValidationErrors({ proxy: 'docker-proxy is using port 80' });

    expect(queuedDeploy()).toBeNull();

    await machine.forceFill({ inventory: { listeners: [{ proto: 'tcp', address: '0.0.0.0', port: 80, pid: 12, exe: '/usr/bin/caddy' }] } }).save();

    (await actingAs(owner).postJson(`${url}/deploy`, { template: 'stalwart', service: 'mail', domain: 'mail.acme.io', port: 8050, proxy: 'caddy' })).assertAccepted();
});

test('a deploy dialog on a new daemon can choose no reverse proxy', async () => {
    let [workspace, , url] = await proxyMachine('0.1.1-pre.52');

    (await actingAs(await ownerOf(workspace)).getJson(`${url}/deploy/taken`)).assertOk().assertJson({ canUseExternalProxy: true });

    [workspace, , url] = await proxyMachine('0.1.1-pre.51');
    (await actingAs(await ownerOf(workspace)).getJson(`${url}/deploy/taken`)).assertOk().assertJson({ canUseExternalProxy: false });
});

test('ports already in use are explained without telling anyone to start caddy over them', () => {
    const explained = DeployFailure.fromError('proxy', 'listen tcp :80: bind: address already in use', [])!;

    expect(explained.cause).toContain('did not stop that program');
    expect(explained.fix).toContain('Choose None');
    expect(explained.command).toBe('ss -ltnp');
});

test('a proxy that won’t start is explained by name', () => {
    const nginx = DeployFailure.fromError('proxy', 'nginx is not running and would not start', [])!;
    expect(nginx.cause).toContain('nginx (the web server that gives it HTTPS)');
    expect(nginx.command).toBe('systemctl enable --now nginx');

    const apache = DeployFailure.fromError('proxy', 'apache2 is not running and would not start', [])!;
    expect(apache.cause).toContain('Apache');
    expect(apache.command).toBe('systemctl enable --now apache2');

    const caddy = DeployFailure.fromError('proxy', 'caddy is not running and would not start', [])!;
    expect(caddy.command).toBe('systemctl enable --now caddy');
});
