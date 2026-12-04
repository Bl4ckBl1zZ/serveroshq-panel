/** tests/Feature/DaemonReleaseTest.php */
import crypto, { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { MachineFactory } from '@tests/factories';
import { call, config, getJson, postJson, testClient, withToken } from '@tests/harness';
import { artisan } from '@/server/console/kernel';
import { Http } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { DaemonRelease } from '@/server/models/DaemonRelease';
import type { Machine } from '@/server/models/Machine';
import { DaemonUpdates } from '@/server/support/DaemonUpdates';

let releases: string;

beforeEach(() => {
    releases = path.join(os.tmpdir(), 'serveros-releases-' + randomBytes(6).toString('hex'));
    config({ 'daemon.releases_path': releases });
});

afterEach(() => fs.rmSync(releases, { recursive: true, force: true }));

function releaseBinary(version: string, arch: string): string {
    return `serverosd ${version} ${arch}`;
}

function sha256(body: string): string {
    return crypto.createHash('sha256').update(body).digest('hex');
}

function releasePayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    const payload: Record<string, unknown> = {
        version: 'v0.1.1-pre.1',
        arch: 'amd64',
        channel: 'canary',
        signature: Buffer.from('s'.repeat(64)).toString('base64'),
        min_from: null,
        notes_url: null,
        ...overrides,
    };

    return { sha256: sha256(releaseBinary(String(payload.version), String(payload.arch ?? 'arm64'))), ...payload };
}

function serveRelease(version: string, arch: string): void {
    fs.mkdirSync(DaemonRelease.path(version), { recursive: true });
    fs.writeFileSync(DaemonRelease.path(version, DaemonRelease.fileName(version, arch)), releaseBinary(version, arch));
}

test('CI registers releases with the deploy token, and daemons read the latest for their channel', async () => {
    config({ 'daemon.deploy_token': 'ci-secret', 'daemon.releases_url': 'https://serveros.com/releases/daemon' });

    serveRelease('v0.1.1-pre.1', 'amd64');
    serveRelease('v0.1.0', 'amd64');

    (await postJson('/api/daemon/releases', releasePayload())).assertUnauthorized();
    (await withToken('ci-secret').postJson('/api/daemon/releases', releasePayload())).assertCreated();
    (await withToken('ci-secret').postJson('/api/daemon/releases', releasePayload({ version: 'v0.1.0', channel: 'stable' }))).assertCreated();

    (await getJson('/api/daemon/releases/latest?channel=stable&arch=x86_64'))
        .assertOk()
        .assertJson({ version: 'v0.1.0', url: 'https://serveros.com/releases/daemon/v0.1.0/serverosd-v0.1.0-linux-amd64' });
    (await getJson('/api/daemon/releases/latest?channel=canary&arch=x86_64')).assertJson({ version: 'v0.1.1-pre.1' });
    (await getJson('/api/daemon/releases/latest?channel=stable&arch=aarch64')).assertNotFound();
});

test('the installer can read the signature of the exact version it downloads', async () => {
    config({ 'daemon.deploy_token': 'ci-secret' });
    serveRelease('v0.1.1-pre.1', 'amd64');
    serveRelease('v0.1.0', 'amd64');
    (await withToken('ci-secret').postJson('/api/daemon/releases', releasePayload({ channel: 'stable', signature: 'bmV3ZXI=' }))).assertCreated();
    (await withToken('ci-secret').postJson('/api/daemon/releases', releasePayload({ version: 'v0.1.0', channel: 'stable', signature: 'b2xkZXI=' }))).assertCreated();

    (await getJson('/api/daemon/releases/latest?arch=amd64&version=v0.1.0')).assertOk().assertJson({ version: 'v0.1.0', signature: 'b2xkZXI=' });
    (await getJson('/api/daemon/releases/latest?arch=amd64')).assertJson({ version: 'v0.1.1-pre.1' });
    (await getJson('/api/daemon/releases/latest?arch=amd64&version=v9.9.9')).assertNotFound();
    (await getJson('/api/daemon/releases/latest?arch=arm64&version=v0.1.0')).assertNotFound();
});

test('versions order like semver, prereleases included', () => {
    expect(DaemonRelease.compare('v0.1.0-pre.2', 'v0.1.0-pre.1')).toBe(1);
    expect(DaemonRelease.compare('0.1.0-pre.10', '0.1.0-pre.9')).toBe(1);
    expect(DaemonRelease.compare('v0.1.0', 'v0.1.0-pre.9')).toBe(1);
    expect(DaemonRelease.compare('v0.1.0-pre.1', 'v0.1.0')).toBe(-1);
    expect(DaemonRelease.compare('0.2.0-pre.1', '0.1.9')).toBe(1);
    expect(DaemonRelease.compare('1.0.0-alpha', '1.0.0-beta')).toBe(-1);
    expect(DaemonRelease.compare('v1.0.0', '1.0.0+build')).toBe(0);
});

test('CI uploads the files first, and a release whose binary isn’t served is refused', async () => {
    config({ 'daemon.deploy_token': 'ci-secret' });
    // $this->call() sends only the server variables it is given, never the default headers withToken() set.
    const upload = (file: string, body: string, token: string | null = 'ci-secret') => {
        testClient().withoutHeader('Authorization');
        const server: Record<string, string> = { HTTP_ACCEPT: 'application/json', CONTENT_TYPE: 'application/octet-stream' };
        if (token) server.HTTP_AUTHORIZATION = `Bearer ${token}`;
        return call('PUT', `/api/daemon/releases/v0.2.0-pre.1/${file}`, {}, {}, {}, server, body);
    };

    (await withToken('ci-secret').postJson('/api/daemon/releases', releasePayload({ version: 'v0.2.0-pre.1', channel: 'stable' })))
        .assertUnprocessable()
        .assertJsonValidationErrors('sha256');

    (await upload('serverosd-v0.2.0-pre.1-linux-amd64', releaseBinary('v0.2.0-pre.1', 'amd64'), null)).assertUnauthorized();
    (await upload('../../.env', 'x')).assertNotFound();
    (await upload('install.sh', 'x')).assertStatus(422);
    (await upload('serverosd-v0.2.0-pre.1-linux-amd64', 'not the signed binary')).assertCreated();
    (await withToken('ci-secret').postJson('/api/daemon/releases', releasePayload({ version: 'v0.2.0-pre.1', channel: 'stable' }))).assertUnprocessable();

    (await upload('serverosd-v0.2.0-pre.1-linux-amd64', releaseBinary('v0.2.0-pre.1', 'amd64')))
        .assertCreated()
        .assertJson({ sha256: sha256(releaseBinary('v0.2.0-pre.1', 'amd64')) });
    (await upload('SHA256SUMS', 'abc  serverosd-v0.2.0-pre.1-linux-amd64\n')).assertCreated();
    expect(fs.readFileSync(`${releases}/v0.2.0-pre.1/SHA256SUMS`, 'utf8')).toContain('serverosd-v0.2.0-pre.1-linux-amd64');

    (await withToken('ci-secret').postJson('/api/daemon/releases', releasePayload({ version: 'v0.2.0-pre.1', channel: 'stable' }))).assertCreated();
    (await getJson('/api/daemon/releases/latest?channel=stable&arch=x86_64')).assertJson({ version: 'v0.2.0-pre.1' });

    expect(fs.readFileSync(`${releases}/stable/VERSION`, 'utf8').trim()).toBe('v0.2.0-pre.1');
});

test('a canary release leaves what new machines install alone', async () => {
    config({ 'daemon.deploy_token': 'ci-secret' });
    serveRelease('v0.1.0', 'amd64');
    serveRelease('v0.1.1-canary.1', 'amd64');

    (await withToken('ci-secret').postJson('/api/daemon/releases', releasePayload({ version: 'v0.1.0', channel: 'stable' }))).assertCreated();
    (await withToken('ci-secret').postJson('/api/daemon/releases', releasePayload({ version: 'v0.1.1-canary.1' }))).assertCreated();

    expect(fs.readFileSync(`${releases}/stable/VERSION`, 'utf8').trim()).toBe('v0.1.0');
});

test('releases can be registered and promoted from the command line', async () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'm')), 'manifest-arm64.json');
    fs.writeFileSync(file, JSON.stringify(releasePayload({ arch: null })));

    await artisan('daemon:release', { manifests: [file] }).assertSuccessful();
    expect((await DaemonRelease.query().sole()).only('arch', 'channel')).toEqual({ arch: 'arm64', channel: 'canary' });

    await artisan('daemon:release', { manifests: [file], '--channel': 'stable' }).assertSuccessful();
    expect((await DaemonRelease.query().sole()).channel).toBe('stable');
    expect(fs.existsSync(`${releases}/stable/VERSION`)).toBe(false);
});

async function updatingMachine(name: string, arch: string, version: string | null, online = true): Promise<Machine> {
    const machine = await MachineFactory.new().create({ name });
    await machine
        .forceFill({
            uid: crypto.randomUUID(),
            last_seen_at: online ? now() : now().subHour(),
            daemon_version: version,
            facts: { arch },
        })
        .save();

    return machine;
}

function controlsSent(): { uid: string; control: Record<string, unknown> }[] {
    return Http.recorded()
        .map(([request]) => request)
        .filter((r) => r.url().endsWith('/control'))
        .map((r) => ({ uid: r.url().split('/')[4], control: r.data().control as Record<string, unknown> }));
}

test('a stable release is offered to machines as soon as it’s registered', async () => {
    config({ 'daemon.deploy_token': 'ci-secret', 'daemon.gateway_internal_url': 'http://127.0.0.1:8090', 'daemon.gateway_secret': 'gateway-secret' });
    Http.fake({ '127.0.0.1:8090/*': Http.response({ ok: true }) });

    const behind = await updatingMachine('behind', 'x86_64', 'v0.1.1-pre.2');
    await updatingMachine('current', 'x86_64', 'v0.1.1-pre.4');
    await updatingMachine('asleep', 'x86_64', 'v0.1.1-pre.2', false);
    await updatingMachine('arm', 'aarch64', 'v0.1.1-pre.2');

    serveRelease('v0.1.1-pre.4', 'amd64');
    (await withToken('ci-secret').postJson('/api/daemon/releases', releasePayload({ version: 'v0.1.1-pre.4', channel: 'stable' }))).assertCreated();

    const sent = controlsSent();
    expect(sent).toHaveLength(1);
    expect(sent[0].uid).toBe(behind.uid);
    expect(sent[0].control).toMatchObject({ type: 'self_update', version: 'v0.1.1-pre.4', channel: 'stable', approved: false });

    serveRelease('v0.1.1-canary.1', 'amd64');
    (await withToken('ci-secret').postJson('/api/daemon/releases', releasePayload({ version: 'v0.1.1-canary.1', channel: 'canary' }))).assertCreated();
    expect(controlsSent()).toHaveLength(1);
});

test('daemon:push-update offers the newest release now, and says which machines it couldn’t reach', async () => {
    config({ 'daemon.gateway_internal_url': 'http://127.0.0.1:8090', 'daemon.gateway_secret': 'gateway-secret' });
    const gone = await updatingMachine('gone', 'aarch64', 'v0.1.1-pre.2');
    Http.fake({
        [`127.0.0.1:8090/machines/${gone.uid}/*`]: Http.response([], 404),
        '127.0.0.1:8090/*': Http.response({ ok: true }),
    });
    await updatingMachine('web', 'x86_64', 'v0.1.1-pre.2');
    for (const arch of ['amd64', 'arm64']) {
        await DaemonRelease.query().create(releasePayload({ version: 'v0.1.1-pre.4', arch, channel: 'stable' }));
    }

    await artisan('daemon:push-update')
        .expectsOutputToContain('1 machines offered the update: web')
        .expectsOutputToContain('gone: The daemon is offline.')
        .assertSuccessful();
});

test('a release beats its prereleases when working out who’s behind', () => {
    expect(DaemonUpdates.newer('v0.1.1', 'v0.1.1-pre.4')).toBe(true);
    expect(DaemonUpdates.newer('v0.1.1-pre.10', 'v0.1.1-pre.9')).toBe(true);
    expect(DaemonUpdates.newer('v0.1.1-pre.4', 'v0.1.1-pre.4')).toBe(false);
    expect(DaemonUpdates.newer('v0.1.1-pre.4', 'v0.1.1')).toBe(false);
    expect(DaemonUpdates.newer('v0.1.1-pre.4', null)).toBe(true);
});
