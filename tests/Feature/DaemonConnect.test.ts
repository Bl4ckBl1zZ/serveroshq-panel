/** tests/Feature/DaemonConnectTest.php */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto, { randomBytes } from 'node:crypto';
import { expect, test } from 'vitest';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, postJson, viewAsUrl, withServerVariables } from '@tests/harness';
import { daemonCsr, x509Parse } from '@tests/Support/Daemon';
import { Auth } from '@/server/auth';
import { Artisan } from '@/server/console/kernel';
import { Plan } from '@/server/enums/Plan';
import { SendNtfy } from '@/server/jobs/SendNtfy';
import { now } from '@/server/laravel/clock';
import { Activity } from '@/server/models/Activity';
import { AdminAction } from '@/server/models/AdminAction';
import { DaemonEnrolment } from '@/server/models/DaemonEnrolment';
import { ImpersonationSession } from '@/server/models/ImpersonationSession';
import { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Queue } from '@/server/queue';
import { ActivityLine } from '@/server/support/Activity/ActivityLine';

function connectUrl(workspace: Workspace): string {
    return workspace.url() + '/machines/connect';
}

const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;

/** A CA of its own for one test (daemon:ca init); the caller removes the directory. */
async function testCa(): Promise<string> {
    const dir = path.join(os.tmpdir(), 'serveros-ca-test-' + randomBytes(5).toString('hex'));
    config({
        'daemon.ca_cert': dir + '/ca.crt',
        'daemon.ca_key': dir + '/ca.key',
        'daemon.gateway_host': 'gateway.serveros.test',
        'daemon.gateway_secret': 'test-gateway-secret',
    });
    await Artisan.call('daemon:ca', { action: 'init' });
    return dir;
}

function tokenIn(command: string): string | null {
    return /--token='([a-f0-9]{64})'/.exec(command)?.[1] ?? null;
}

/** array_replace_recursive() for plain objects. */
function replaceRecursive(base: Record<string, unknown>, replacement: Record<string, unknown>): Record<string, unknown> {
    const out: Record<string, unknown> = { ...base };
    for (const [key, value] of Object.entries(replacement)) {
        const current = out[key];
        out[key] =
            value !== null && typeof value === 'object' && !Array.isArray(value) && current !== null && typeof current === 'object' && !Array.isArray(current)
                ? replaceRecursive(current as Record<string, unknown>, value as Record<string, unknown>)
                : value;
    }
    return out;
}

test('a manager gets a one-time expiring daemon command and a viewer cannot', async () => {
    config({ 'daemon.install_ready': true });
    const workspace = await WorkspaceFactory.new().create();
    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer.id, { role: 'viewer' });

    (await actingAs(viewer).postJson(connectUrl(workspace))).assertForbidden();
    (await actingAs(await ownerOf(workspace)).postJson(connectUrl(workspace))).assertOk().assertJsonStructure(['command', 'expiresAt', 'enrolmentId']);

    const enrolment = await DaemonEnrolment.query().firstOrFail();
    expect(enrolment.token_hash).toHaveLength(64);
    expect(enrolment.expires_at!.between(now().addMinutes(14), now().addMinutes(16))).toBe(true);
});

test('daemon enrolment, gateway handshake and port inventory work together', () => enrolmentHandshakeAndInventory());

export async function enrolmentHandshakeAndInventory(): Promise<void> {
    config({ 'daemon.install_ready': true, 'services.ntfy.topic': 'serveros-team' });
    Queue.fake([SendNtfy]);
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const owner = await ownerOf(workspace);
    const dir = await testCa();

    try {
        const command = String((await actingAs(owner).postJson(connectUrl(workspace))).assertOk().json('command'));
        const token = tokenIn(command);
        expect(token).not.toBeNull();

        const facts = { hostname: 'box-1', os: 'ubuntu', interfaces: [], hosting: { provider: 'Hetzner', region: 'eu-central', zone: 'hel1-dc2', source: 'instance_metadata' } };
        Auth.forgetTestUser();
        const enrol = (await postJson('/api/daemon/enrol', { token, csr: daemonCsr(), daemon_version: 'v0.1.0', protocol_majors: [1], facts }))
            .assertCreated()
            .assertJsonStructure(['machine_id', 'certificate', 'ca', 'panel_host']);

        const uid = String(enrol.json('machine_id'));
        const machine = await Machine.query().where('uid', uid).firstOrFail();
        expect(machine.provider).toBe('Hetzner');
        expect((machine.facts as { hosting: { zone: string } }).hosting.zone).toBe('hel1-dc2');
        const joined = await Activity.query().where('action', 'machine.connect').sole();
        expect(joined.user_id).toBe(owner.id);
        expect(await ActivityLine.sentence(joined)).toBe(owner.name + ' connected box-1');
        expect(joined.ip).toBeNull();
        expect(joined.source).toBe('machine');
        Queue.assertPushed(SendNtfy, (push: SendNtfy) => push.title === 'Machine connected' && push.message === 'A machine connected on Hetzner');
        const certificate = x509Parse(String(enrol.json('certificate')));
        expect(certificate.serialNumberHex.replace(/^0+/, '').toLowerCase()).toBe(machine.certificate_serial);
        (await postJson('/api/daemon/enrol', { token, csr: daemonCsr(), daemon_version: 'v0.1.0', protocol_majors: [1], facts }))
            .assertStatus(409)
            .assertJsonPath('code', 'token_used');

        const headers = { 'X-Gateway-Secret': 'test-gateway-secret' };
        (
            await postJson(
                '/api/gateway/hello',
                { serial: machine.certificate_serial, hello: { machine_id: uid, daemon_version: 'v0.1.0', supported_majors: [1], facts } },
                headers,
            )
        )
            .assertOk()
            .assertJsonPath('ack.major', 1);

        const report = {
            scanned_at: now().getTimestamp(),
            complete: true,
            services: [{ key: 'systemd:nginx.service', name: 'nginx', ports: [80] }],
            listeners: [{ proto: 'tcp', address: '0.0.0.0', port: 80, pid: 11, exe: '/usr/sbin/nginx' }],
            unknown: [],
            warnings: [],
        };
        (
            await postJson(
                `/api/gateway/machines/${uid}/ingest`,
                {
                    envelopes: [
                        { v: 1, kind: 'inventory', payload: report },
                        { v: 1, kind: 'facts', payload: replaceRecursive(facts, { hosting: { provider: 'AWS', region: 'eu-west-2', zone: 'eu-west-2a' } }) },
                    ],
                },
                headers,
            )
        ).assertOk();
        const fresh = (await machine.fresh())!;
        expect(fresh.services_count).toBe(1);
        expect(fresh.provider).toBe('AWS');
        expect((fresh.inventory as { listeners: { port: number }[] }).listeners[0].port).toBe(80);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

test('a machine keeps the name someone gave it when its daemon reconnects, and follows its hostname until then', async () => {
    config({ 'daemon.gateway_secret': 'test-gateway-secret' });
    const machine = await MachineFactory.new().create({ name: 'box-1' });
    await machine.forceFill({ uid: crypto.randomUUID(), certificate_serial: 'abc123', facts: { hostname: 'box-1' } }).save();
    const hello = async (hostname: string) =>
        (
            await postJson(
                '/api/gateway/hello',
                { serial: 'abc123', hello: { machine_id: machine.uid, daemon_version: 'v0.1.0', supported_majors: [1], facts: { hostname } } },
                { 'X-Gateway-Secret': 'test-gateway-secret' },
            )
        ).assertOk();

    await hello('box-2');
    expect((await machine.fresh())!.name).toBe('box-2');

    await (await machine.fresh())!.update({ name: 'Shop database' });
    await hello('box-2');
    await hello('box-3');
    expect((await machine.fresh())!.name).toBe('Shop database');
});

test('a machine behind NAT on an overlay network shows the address it connects from, not its overlay address', async () => {
    config({ 'daemon.install_ready': true });
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const dir = await testCa();

    try {
        const command = String((await actingAs(await ownerOf(workspace)).postJson(connectUrl(workspace))).assertOk().json('command'));
        const token = tokenIn(command);

        const facts = {
            hostname: 'oci-1',
            os: 'ubuntu',
            interfaces: [
                { name: 'lo', addresses: ['127.0.0.1/8'] },
                { name: 'enp0s6', addresses: ['10.0.0.12/24'] },
                { name: 'wt0', addresses: ['100.92.14.7/16'] },
                { name: 'docker0', addresses: ['172.17.0.1/16'] },
            ],
        };
        Auth.forgetTestUser();
        const uid = String(
            (await withServerVariables({ REMOTE_ADDR: '198.51.100.20' }).postJson('/api/daemon/enrol', { token, csr: daemonCsr(), daemon_version: 'v0.1.0', protocol_majors: [1], facts }))
                .assertCreated()
                .json('machine_id'),
        );
        const machine = await Machine.query().where('uid', uid).firstOrFail();
        expect(machine.ip_address).toBe('198.51.100.20');

        const headers = { 'X-Gateway-Secret': 'test-gateway-secret' };
        (
            await postJson(
                '/api/gateway/hello',
                { serial: machine.certificate_serial, hello: { machine_id: uid, daemon_version: 'v0.1.0', supported_majors: [1], facts } },
                headers,
            )
        ).assertOk();
        (await postJson(`/api/gateway/machines/${uid}/ingest`, { envelopes: [{ v: 1, kind: 'facts', payload: facts }] }, headers)).assertOk();
        expect((await machine.fresh())!.ip_address).toBe('198.51.100.20');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('a machine on a private network follows its new address after the network changes it', async () => {
    config({ 'daemon.gateway_secret': 'test-gateway-secret' });
    const machine = await MachineFactory.new().create({ ip_address: '192.168.1.135' });
    await machine.forceFill({ uid: crypto.randomUUID(), certificate_serial: 'abc123' }).save();
    const facts = (address: string) => ({
        hostname: 'box',
        interfaces: [
            { name: 'lo', addresses: ['127.0.0.1'] },
            { name: 'docker0', addresses: ['172.17.0.1/16'] },
            { name: 'eno1', addresses: [`${address}/24`] },
        ],
    });

    (
        await postJson(
            '/api/gateway/hello',
            { serial: 'abc123', hello: { machine_id: machine.uid, daemon_version: 'v0.1.0', supported_majors: [1], facts: facts('192.168.4.135') } },
            { 'X-Gateway-Secret': 'test-gateway-secret' },
        )
    ).assertOk();
    expect((await machine.fresh())!.ip_address).toBe('192.168.4.135');

    (
        await postJson(
            `/api/gateway/machines/${machine.uid}/ingest`,
            { envelopes: [{ v: 1, kind: 'facts', payload: facts('10.0.0.20') }] },
            { 'X-Gateway-Secret': 'test-gateway-secret' },
        )
    ).assertOk();
    expect((await machine.fresh())!.ip_address).toBe('10.0.0.20');
});

test('a machine joining with a command staff left reads as ServerOS Support, with no IP on either row', async () => {
    config({ 'daemon.install_ready': true });
    Queue.fake([SendNtfy]);
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const owner = await ownerOf(workspace);
    const boss = await UserFactory.new().admin().create({ name: 'Boss' });
    const dir = await testCa();

    try {
        await actingAs(boss).post(viewAsUrl(owner), { reason: 'Helping them connect' });
        const command = String((await postJson(connectUrl(workspace))).assertOk().json('command'));
        const token = tokenIn(command);
        const session = await ImpersonationSession.query().sole();
        expect((await DaemonEnrolment.query().sole()).impersonation_session_id).toBe(session.id);

        Auth.forgetTestUser();
        (
            await postJson('/api/daemon/enrol', {
                token,
                csr: daemonCsr(),
                daemon_version: 'v0.1.0',
                protocol_majors: [1],
                facts: { hostname: 'box-1', os: 'ubuntu', interfaces: [] },
            })
        ).assertCreated();

        const joined = await Activity.query().where('action', 'machine.connect').sole();
        expect(joined.user_id).toBeNull();
        expect(joined.impersonation_session_id).toBe(session.id);
        expect(await ActivityLine.sentence(joined)).toBe('ServerOS Support connected box-1');
        expect(joined.ip).toBeNull();
        expect(joined.user_agent).toBeNull();
        const copy = (await AdminAction.query().where('action', 'viewas.write').get()).find((a) => (a.meta as Record<string, unknown> | null)?.action === 'machine.connect')!;
        expect(copy.admin_id).toBe(boss.id);
        expect(copy.impersonation_session_id).toBe(session.id);
        expect(copy.ip).toBeNull();
        expect(copy.user_agent).toBeNull();
        expect(copy.meta).toMatchObject({ action: 'machine.connect', as: owner.name });
        expect(String((copy.meta as Record<string, unknown>).what)).toContain('box-1');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('a fresh command can replace your unused ones, so they stop holding the plan’s machine places', async () => {
    config({ 'daemon.install_ready': true });
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const owner = await ownerOf(workspace);

    const first = (await actingAs(owner).postJson(connectUrl(workspace))).assertOk().json('enrolmentId');

    (await actingAs(owner).postJson(connectUrl(workspace), { replace: true })).assertOk();
    expect((await DaemonEnrolment.query().find(first))!.expires_at!.isFuture()).toBe(false);
    expect(await DaemonEnrolment.query().where('expires_at', '>', now()).count()).toBe(1);
});

test('at the machine limit, a new command takes the place of your own unused one, as after a failed install', async () => {
    config({ 'daemon.install_ready': true });
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const owner = await ownerOf(workspace);
    const limit = workspace.machineLimit()!;
    await MachineFactory.new().count(limit - 1).for(workspace).create();

    const first = (await actingAs(owner).postJson(connectUrl(workspace))).assertOk().json('enrolmentId');
    const second = (await actingAs(owner).postJson(connectUrl(workspace))).assertOk().json('enrolmentId');

    expect((await DaemonEnrolment.query().find(first))!.expires_at!.isFuture()).toBe(false);
    expect((await DaemonEnrolment.query().find(second))!.expires_at!.isFuture()).toBe(true);

    const teammate = await UserFactory.new().create();
    await workspace.members().attach(teammate.id, { role: 'admin' });
    (await actingAs(teammate).postJson(connectUrl(workspace))).assertStatus(409);
    expect((await DaemonEnrolment.query().find(second))!.expires_at!.isFuture()).toBe(true);
});
