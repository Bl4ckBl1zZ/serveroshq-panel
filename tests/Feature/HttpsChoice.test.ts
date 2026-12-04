/** tests/Feature/HttpsChoiceTest.php */
import crypto from 'node:crypto';
import { beforeEach, expect, test } from 'vitest';
import { now } from '@/server/laravel/clock';
import { Machine } from '@/server/models/Machine';
import type { Workspace } from '@/server/models/Workspace';
import { MachineFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs } from '@tests/harness';
import { fakeGateway, lastSentJob, ownerOf } from './AppsDeploy.helpers';

beforeEach(() => {
    fakeGateway({}, { 'daemon.https_choice_since': '0.1.1-pre.41' });
});

async function httpsMachine(version = '0.1.1-pre.41'): Promise<[Workspace, string]> {
    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1', ip_address: '203.0.113.7' });
    await machine.forceFill({ uid: crypto.randomUUID(), last_seen_at: now(), daemon_version: version, facts: { docker_version: '27.0.1' } }).save();

    return [workspace, `${workspace.url()}/machines/${machine.id}`];
}

test('a deploy can serve its domain over plain HTTP, and says the address is http', async () => {
    const [workspace, url] = await httpsMachine();

    (await actingAs(await ownerOf(workspace)).postJson(`${url}/deploy`, { template: 'uptime-kuma', service: 'status', domain: 'status.acme.io', https: false }))
        .assertAccepted()
        .assertJsonPath('url', 'http://status.acme.io');

    expect(lastSentJob()).toMatchObject({ domains: ['status.acme.io'], https: false });
});

test('HTTPS is sent when it is chosen, and left to the daemon when it is not said', async () => {
    const [workspace, url] = await httpsMachine();
    const owner = await ownerOf(workspace);

    (await actingAs(owner).postJson(`${url}/deploy`, { template: 'uptime-kuma', service: 'status', domain: 'status.acme.io', https: true }))
        .assertAccepted()
        .assertJsonPath('url', 'https://status.acme.io');
    expect(lastSentJob()).toMatchObject({ https: true });

    (await actingAs(owner).postJson(`${url}/deploy`, { template: 'uptime-kuma', service: 'status2', domain: 'status2.acme.io' })).assertAccepted();
    expect(lastSentJob()).not.toHaveProperty('https');
});

test('without a domain there is nothing to serve over HTTPS', async () => {
    const [workspace, url] = await httpsMachine();

    (await actingAs(await ownerOf(workspace)).postJson(`${url}/deploy`, { template: 'uptime-kuma', service: 'status', https: false })).assertAccepted();

    expect(lastSentJob()).not.toHaveProperty('https');
});

test('an older daemon can’t turn HTTPS off, but asking for HTTPS is fine', async () => {
    const [workspace, url] = await httpsMachine('0.1.1-pre.40');
    const owner = await ownerOf(workspace);

    (await actingAs(owner).postJson(`${url}/deploy`, { template: 'uptime-kuma', service: 'status', domain: 'status.acme.io', https: false }))
        .assertUnprocessable()
        .assertJsonValidationErrors({ https: 'too old to serve a domain without HTTPS' });
    expect(lastSentJob()).toBeNull();

    (await actingAs(owner).postJson(`${url}/deploy`, { template: 'uptime-kuma', service: 'status', domain: 'status.acme.io', https: true })).assertAccepted();
    expect(lastSentJob()).not.toHaveProperty('https');
});

test('the deploy dialog is told whether the machine can turn HTTPS off', async () => {
    let [workspace, url] = await httpsMachine();
    (await actingAs(await ownerOf(workspace)).getJson(`${url}/deploy/taken`)).assertOk().assertJson({ canChooseHttps: true });

    [workspace, url] = await httpsMachine('0.1.1-pre.40');
    (await actingAs(await ownerOf(workspace)).getJson(`${url}/deploy/taken`)).assertOk().assertJson({ canChooseHttps: false });
});

test('the deploy dialog offers a free sslip.io address only for a public IPv4 machine', async () => {
    const [workspace, url] = await httpsMachine();
    const owner = await ownerOf(workspace);
    (await actingAs(owner).getJson(`${url}/deploy/taken`)).assertOk().assertJson({ freeAddress: '203-0-113-7.sslip.io' });

    for (const ip of ['10.0.0.5', '192.168.1.2', '100.64.1.1', '127.0.0.1', '2001:db8::1', '']) {
        const machine = (await Machine.query().latest('id').first())!;
        await machine.forceFill({ ip_address: ip }).save();
        (await actingAs(owner).getJson(`${url}/deploy/taken`)).assertOk().assertJson({ freeAddress: null });
    }
});

test('an app can deploy on its free address', async () => {
    const [workspace, url] = await httpsMachine();
    (await actingAs(await ownerOf(workspace)).postJson(`${url}/deploy`, { template: 'uptime-kuma', service: 'status', domain: 'status.203-0-113-7.sslip.io' })).assertAccepted();
    expect(lastSentJob()!.domains).toEqual(['status.203-0-113-7.sslip.io']);
});
