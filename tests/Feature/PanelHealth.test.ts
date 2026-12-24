/** tests/Feature/PanelHealthTest.php */
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { artisan } from '@/server/console/kernel';
import { buildSchedule, runEvent } from '@/server/console/schedule';
import { db } from '@/server/db';
import { ConnectionException, Factory, Http } from '@/server/httpClient';
import { Cache } from '@/server/laravel/cache';
import { RecordQueueHeartbeat } from '@/server/jobs/RecordQueueHeartbeat';
import { Heartbeat } from '@/server/support/Heartbeat';
import { now } from '@/server/laravel/clock';
import { app } from '@/server/laravel/container';
import { Activity } from '@/server/models/Activity';
import { Queue } from '@/server/queue';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { ActivityLine } from '@/server/support/Activity/ActivityLine';
import { SelfHostedEntitlements } from '@/server/support/Entitlements/SelfHostedEntitlements';
import { PanelHealth } from '@/server/support/Health/PanelHealth';
import { type ServedCertificate, TlsCertificates } from '@/server/support/Health/TlsCertificates';
import { UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, type AssertableInertia, config, freezeTime, pestTest, travel } from '@tests/harness';

const TUNNEL_READY = 'http://cloudflared:20241/ready';

class FakeCertificates extends TlsCertificates {
    asked: [string, number][] = [];

    answer: ServedCertificate | null = null;

    override async fetch(host: string, port: number): Promise<ServedCertificate | null> {
        this.asked.push([host, port]);

        return this.answer;
    }
}

let certs: FakeCertificates;

function fakeCertificate(expires: { getTimestamp(): number } | null, issuer: string | null = null): FakeCertificates {
    const fake = new FakeCertificates();
    fake.answer = expires === null ? null : { matchesHost: true, expiresAt: expires.getTimestamp(), issuer };
    app.instance(TlsCertificates.phpClass, fake);

    return fake;
}

afterEach(() => { vi.restoreAllMocks(); });

beforeEach(async () => {
    freezeTime();
    vi.spyOn(PanelHealth, 'diskUsed').mockReturnValue(40);
    await Heartbeat.Scheduler.record();
    config({ 'daemon.install_ready': false });
    config({ 'serveros.edition': 'self-hosted', 'app.url': 'https://panel.example.com', 'serveros.tunnel': null });
    app.forgetInstance('entitlements');
    app.instance('entitlements', new SelfHostedEntitlements());
    await db().updateTable('install_identity').set({ set_up_at: now().toDateTimeString() } as never).where('id', '=', 1).execute();
    Http.swap(new Factory());
    Http.preventStrayRequests();
    certs = fakeCertificate(now().addDays(60), 'Let’s Encrypt');
});

function healthUrl(workspace: Workspace): string {
    return workspace.url() + '/settings/general';
}

const owner = async (workspace: Workspace): Promise<User> => (await workspace.owner())!;

test('the gateway uses the advertised name through the Docker host and only the hourly check connects', async () => {
    config({ 'daemon.install_ready': true, 'daemon.gateway_host': 'gateway.example.com:8443', 'daemon.gateway_probe_host': 'host.docker.internal', 'serveros.tunnel': 'cloudflare' });
    const fetch = vi.spyOn(certs, 'fetch');
    expect(await PanelHealth.gateway()).toEqual({ status: 'pending' });
    expect(fetch).not.toHaveBeenCalled();
    expect(await PanelHealth.gateway(true)).toMatchObject({ status: 'ok', host: 'gateway.example.com:8443' });
    expect(fetch).toHaveBeenCalledWith('gateway.example.com', 8443, 'host.docker.internal');
    expect(await PanelHealth.gateway()).toMatchObject({ status: 'ok' });
    expect(fetch).toHaveBeenCalledTimes(1);
    config({ 'daemon.gateway_host': 'other.example.com' });
    expect(await PanelHealth.gateway()).toEqual({ status: 'pending' });
    config({ 'daemon.install_ready': false });
    expect(await PanelHealth.gateway(true)).toBeNull();
});

test.each([
    ['bound to one address (--bind)', '203.0.113.10'],
    ['bound to an IPv6 address', '2001:db8::10'],
])('the gateway uses the advertised name for TLS and the configured probe address: %s', async (_name, probe) => {
    config({ 'daemon.install_ready': true, 'daemon.gateway_host': 'gateway.example.com:8443', 'daemon.gateway_probe_host': probe });
    const fetch = vi.spyOn(certs, 'fetch');
    expect(await PanelHealth.gateway(true)).toMatchObject({ status: 'ok', host: 'gateway.example.com:8443' });
    expect(fetch).toHaveBeenCalledWith('gateway.example.com', 8443, probe);
});

// PHP builds an ssl:// URL, where IPv6 needs brackets. Node takes the host on its own, without them.
test.each([
    ['2001:db8::10', '2001:db8::10'],
    ['[2001:db8::10]', '2001:db8::10'],
    ['203.0.113.10', '203.0.113.10'],
    ['host.docker.internal', 'host.docker.internal'],
])('the certificate check connects to an IPv6 address without brackets: %s', (host, connectHost) => {
    expect(TlsCertificates.address(host, 8443)).toEqual({ host: connectHost, port: 8443 });
});

test.each([
    ['unreachable', 'panel.gateway_unreachable'],
    ['mismatch', 'panel.gateway_certificate_mismatch'],
    ['expired', 'panel.gateway_certificate_expiring'],
    ['expiring', 'panel.gateway_certificate_expiring'],
])('a gateway that is %s warns each admin workspace once', async (status, action) => {
    config({ 'daemon.install_ready': true, 'daemon.gateway_host': 'gateway.example.com:8443', 'app.url': 'http://panel.example.com' });
    const workspace = await WorkspaceFactory.new().create();
    certs.answer = status === 'unreachable' ? null : {
        matchesHost: status !== 'mismatch', expiresAt: now().addDays(status === 'expired' ? -1 : 7).getTimestamp(), issuer: 'Example',
    };
    await artisan('panel:check-health').assertFailed();
    await artisan('panel:check-health').assertFailed();
    expect((await PanelHealth.gateway())?.status).toBe(status);
    const warning = await Activity.query().where('action', action).sole();
    expect(warning.workspace_id).toBe(workspace.id);
    expect(await ActivityLine.sentence(warning)).toContain('gateway.example.com:8443');
});

test('a full storage volume and a stalled scheduler warn independently, but never on a prefetch', async () => {
    await WorkspaceFactory.new().create();
    vi.mocked(PanelHealth.diskUsed).mockReturnValue(90);
    travel(3).minutes();
    expect(await PanelHealth.props(true)).toMatchObject({ disk: { low: true }, scheduler: { ok: false }, worker: null });
    expect(await Activity.query().where('action', 'panel.scheduler_stopped').count()).toBe(0);
    await PanelHealth.checkScheduler();
    expect(await Activity.query().where('action', 'panel.scheduler_stopped').count()).toBe(1);
    await PanelHealth.props();
    await artisan('panel:check-health').assertFailed();
    expect(await Activity.query().where('action', 'panel.scheduler_stopped').count()).toBe(1);
    expect(await Activity.query().where('action', 'panel.disk_full').count()).toBe(1);
});

test('only async queues need a worker and missed worker heartbeats warn after 45 minutes of monitoring', async () => {
    await WorkspaceFactory.new().create();
    expect((await PanelHealth.host()).worker).toBeNull();
    config({ 'queue.default': 'database' });
    Queue.fake();
    const heartbeat = (await buildSchedule()).events().find((event) => event.description === 'queue-heartbeat')!;
    expect((await runEvent(heartbeat)).status).toBe('ran');
    Queue.assertPushed(RecordQueueHeartbeat, 1);
    expect((await PanelHealth.host()).worker).toBeNull();
    travel(45).minutes();
    expect((await PanelHealth.host()).worker).toBeNull();
    await Heartbeat.Scheduler.record();
    await artisan('panel:check-health').assertFailed();
    expect(await Activity.query().where('action', 'panel.worker_stopped').count()).toBe(1);
    await new RecordQueueHeartbeat().handle();
    expect((await PanelHealth.host()).worker?.ok).toBe(true);
    await artisan('panel:check-health').assertSuccessful();
});

test('the cloud edition skips health probes and warnings', async () => {
    config({ 'serveros.edition': 'cloud' });
    await Cache.forget(Heartbeat.Scheduler.key);
    await artisan('panel:check-health').assertSuccessful();
    expect(certs.asked).toHaveLength(0);
});

test('only the install’s admins see the panel’s health', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const member = await UserFactory.new().create();
    await workspace.members().attach(member.id, { role: 'admin' });

    (await actingAs(member).get(healthUrl(workspace))).assertInertia((page: AssertableInertia) => page.where('panelHealth', null));
    expect(certs.asked).toStrictEqual([]);

    (await actingAs(await owner(workspace)).get(healthUrl(workspace))).assertInertia((page: AssertableInertia) =>
        page
            .where('panelHealth.certificate.status', 'ok')
            .where('panelHealth.certificate.host', 'panel.example.com')
            .where('panelHealth.certificate.daysLeft', 60)
            .where('panelHealth.certificate.issuer', 'Let’s Encrypt')
            .where('panelHealth.tunnel', null),
    );
    expect(certs.asked).toStrictEqual([['panel.example.com', 443]]);

    config({ 'serveros.edition': 'cloud' });
    (await actingAs(await owner(workspace)).get(healthUrl(workspace))).assertInertia((page: AssertableInertia) => page.where('panelHealth', null));
});

test('the certificate is read once an hour, not on every visit', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const user = await owner(workspace);

    (await actingAs(user).get(healthUrl(workspace))).assertOk();
    (await actingAs(user).get(healthUrl(workspace))).assertOk();
    expect(certs.asked).toHaveLength(1);

    travel(61).minutes();
    (await actingAs(user).get(healthUrl(workspace))).assertOk();
    expect(certs.asked).toHaveLength(2);
});

test('a certificate with fewer than 14 days left warns the admins once a day', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const other = await WorkspaceFactory.new().create();
    certs.answer = { matchesHost: true, expiresAt: now().addDays(9).addHour().getTimestamp(), issuer: 'Let’s Encrypt' };

    await artisan('panel:check-health').expectsOutputToContain('Fewer than 14 days left.').assertFailed();
    await artisan('panel:check-health').assertFailed();

    const warning = await Activity.query().where('action', 'panel.certificate_expiring').sole();
    expect(warning.workspace_id).toBe(workspace.id);
    expect(await ActivityLine.sentence(warning)).toBe('panel.example.com has an HTTPS certificate that expires in 9 days');
    expect((await PanelHealth.certificate()).status).toBe('expiring');
    expect(await Activity.query().where('workspace_id', other.id).exists()).toBe(false);

    travel(25).hours();
    await artisan('panel:check-health').assertFailed();
    expect(await Activity.query().where('action', 'panel.certificate_expiring').count()).toBe(2);
});

test('an expired certificate says so', async () => {
    certs.answer = { matchesHost: true, expiresAt: now().subDay().getTimestamp(), issuer: 'Let’s Encrypt' };
    await WorkspaceFactory.new().create();

    await artisan('panel:check-health').assertFailed();

    expect(await PanelHealth.certificate()).toMatchObject({ status: 'expired', daysLeft: 0 });
    expect(await ActivityLine.sentence(await Activity.query().where('action', 'panel.certificate_expiring').sole())).toBe('panel.example.com has an expired HTTPS certificate');
});

pestTest(
    'a healthy certificate, Caddy’s short local one or none at all doesn’t warn',
    {
        'valid for months': [() => ({ matchesHost: true, expiresAt: now().addDays(80).getTimestamp(), issuer: 'Let’s Encrypt' }), 'ok'],
        local: [() => ({ matchesHost: true, expiresAt: now().addHours(11).getTimestamp(), issuer: 'Caddy Local Authority - ECC Intermediate' }), 'local'],
        unreachable: [null, 'unreachable'],
    } as Record<string, [(() => ServedCertificate) | null, string]>,
    async (answer, status) => {
        await WorkspaceFactory.new().create();
        certs.answer = answer === null ? null : answer();

        await artisan('panel:check-health').assertSuccessful();

        expect((await PanelHealth.certificate()).status).toBe(status);
        expect(await Activity.query().where('action', 'panel.certificate_expiring').exists()).toBe(false);
    },
);

test('a panel on plain http has no certificate to read', async () => {
    config({ 'app.url': 'http://panel.example.com' });

    expect((await PanelHealth.certificate(true)).status).toBe('plain');
    expect(certs.asked).toStrictEqual([]);
});

test('behind a Cloudflare Tunnel, Cloudflare does HTTPS and cloudflared says whether it’s connected', async () => {
    config({ 'serveros.tunnel': 'cloudflare' });
    const workspace = await WorkspaceFactory.new().create();
    Http.fake({ [TUNNEL_READY]: Http.response({ status: 200, readyConnections: 4, connectorId: 'a54c7280' }) });

    (await actingAs(await owner(workspace)).get(healthUrl(workspace))).assertInertia((page: AssertableInertia) =>
        page.where('panelHealth.certificate.status', 'cloudflare').where('panelHealth.tunnel.status', 'connected').where('panelHealth.tunnel.connections', 4),
    );
    expect(certs.asked).toStrictEqual([]);
    Http.assertSentCount(1);
});

test('a tunnel with no connections is down, and an unreachable cloudflared is unknown', async () => {
    config({ 'serveros.tunnel': 'cloudflare' });

    // What cloudflared answers while it can't reach Cloudflare.
    Http.fake({ [TUNNEL_READY]: Http.response({ status: 503, readyConnections: 0, connectorId: 'a54c7280' }, 503) });
    expect(await PanelHealth.tunnel(true)).toMatchObject({ status: 'down', connections: 0 });

    Http.swap(new Factory());
    Http.fake({
        [TUNNEL_READY]: () => {
            throw new ConnectionException('Could not resolve host: cloudflared');
        },
    });
    expect(await PanelHealth.tunnel(true)).toMatchObject({ status: 'unknown', connections: null });

    Http.swap(new Factory());
    Http.fake({ [TUNNEL_READY]: Http.response('Not found', 404) });
    expect((await PanelHealth.tunnel(true))?.status).toBe('unknown');
});

test('the check runs every hour on self-hosted installs only', async () => {
    const scheduled = async () => (await buildSchedule()).events().filter((event) => String(event.command).includes('panel:check-health'));

    // The test app boots as ServerOS Cloud, so the schedule has no check yet.
    config({ 'serveros.edition': 'cloud' });
    expect(await scheduled()).toHaveLength(0);

    config({ 'serveros.edition': 'self-hosted' });

    expect(await scheduled()).toHaveLength(1);
    expect((await scheduled())[0]?.expression).toBe('47 * * * *');
});
