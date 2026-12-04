/** tests/Feature/SupportBundleTest.php */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import yauzl from 'yauzl';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { SCHEDULER_HEARTBEAT_KEY } from '@/server/console/schedule';
import { db } from '@/server/db';
import { ConnectionException, Factory, Http } from '@/server/httpClient';
import { Cache } from '@/server/laravel/cache';
import { now } from '@/server/laravel/clock';
import { config as readConfig } from '@/server/laravel/config';
import { app } from '@/server/laravel/container';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { SelfHostedEntitlements } from '@/server/support/Entitlements/SelfHostedEntitlements';
import { Redactor } from '@/server/support/SupportBundle/Redactor';
import { SupportBundle } from '@/server/support/SupportBundle/SupportBundle';
import { UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, type AssertableInertia, config, get, type TestResponse } from '@tests/harness';

type Bag = Record<string, unknown>;

let versionFile: string;
let logFile: string;

beforeEach(() => {
    versionFile = path.join(os.tmpdir(), 'serveros-version' + randomBytes(5).toString('hex'));
    fs.writeFileSync(versionFile, '1.3.2\n');
    config({ 'serveros.updates.version_file': versionFile });

    logFile = path.join(os.tmpdir(), 'serveros-log' + randomBytes(5).toString('hex'));
    fs.writeFileSync(logFile, '');
    config({ 'logging.channels.single.path': logFile });

    config({ 'daemon.gateway_internal_url': 'http://127.0.0.1:8090' });
    Http.swap(new Factory());
    Http.fake({ '127.0.0.1:8090/*': Http.response('', 404) });
});

afterEach(() => {
    fs.rmSync(versionFile, { force: true });
    fs.rmSync(logFile, { force: true });
});

async function supportBundleSelfHosted(): Promise<void> {
    config({ 'serveros.edition': 'self-hosted' });
    app.forgetInstance('entitlements');
    app.instance('entitlements', new SelfHostedEntitlements());
    await db().updateTable('install_identity').set({ set_up_at: now().toDateTimeString() } as never).where('id', '=', 1).execute();
}

/** Every file in the downloaded zip, by name. */
async function supportBundleFiles(response: TestResponse): Promise<Record<string, string>> {
    const body = response.baseResponse.body as Uint8Array;
    expect(body).toBeInstanceOf(Uint8Array);
    const zip = await new Promise<yauzl.ZipFile>((resolve, reject) => yauzl.fromBuffer(Buffer.from(body), { lazyEntries: true }, (err, file) => (err ? reject(err) : resolve(file))));
    const files: Record<string, string> = {};
    await new Promise<void>((resolve, reject) => {
        zip.on('entry', (entry: yauzl.Entry) => {
            zip.openReadStream(entry, (err, stream) => {
                if (err) return reject(err);
                const chunks: Buffer[] = [];
                stream.on('data', (chunk: Buffer) => chunks.push(chunk));
                stream.on('end', () => {
                    files[entry.fileName] = Buffer.concat(chunks).toString('utf8');
                    zip.readEntry();
                });
            });
        });
        zip.on('end', () => resolve());
        zip.on('error', reject);
        zip.readEntry();
    });

    return files;
}

const owner = async (workspace: Workspace): Promise<User> => (await workspace.owner())!;

test('only the install admin of a self-hosted panel can download it', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const url = workspace.url() + '/settings/support-bundle';

    (await get(url)).assertRedirect();
    (await actingAs(await owner(workspace)).get(url)).assertNotFound();

    await supportBundleSelfHosted();
    // Laravel's routes keep the dashboard domain they booted with (Cloud's); the port's router
    // reads the edition on each request, so the address is the self-hosted one from here.
    const selfHostedUrl = workspace.url() + '/settings/support-bundle';
    const member = await UserFactory.new().create();
    await workspace.members().attach(member.id, { role: 'admin' });
    (await actingAs(member).get(selfHostedUrl)).assertNotFound();

    (await actingAs(await owner(workspace)).get(selfHostedUrl)).assertOk().assertHeader('Content-Type', 'application/zip').assertDownload();
});

test('the download is throttled', async () => {
    await supportBundleSelfHosted();
    const workspace = await WorkspaceFactory.new().create();
    const url = workspace.url() + '/settings/support-bundle';

    for (let i = 1; i <= 5; i++) {
        (await actingAs(await owner(workspace)).get(url)).assertOk();
    }
    (await actingAs(await owner(workspace)).get(url)).assertTooManyRequests();
});

test('the bundle has versions, drivers, health checks and the end of the log', async () => {
    await supportBundleSelfHosted();
    await Cache.forever(SCHEDULER_HEARTBEAT_KEY, now().subMinute().getTimestamp());
    const workspace = await WorkspaceFactory.new().create();
    fs.writeFileSync(logFile, Array.from({ length: 600 }, (_, i) => `[2026-11-30 10:00:00] production.INFO: line ${i + 1}`).join('\n') + '\n');

    const files = await supportBundleFiles(await actingAs(await owner(workspace)).get(workspace.url() + '/settings/support-bundle'));

    expect(Object.keys(files).sort()).toStrictEqual(['README.txt', 'laravel.log', 'summary.json']);
    const summary = JSON.parse(files['summary.json']!) as Record<string, Bag>;
    const health = summary.health as Record<string, Bag>;
    expect(summary.panel!.version).toBe('1.3.2');
    expect(summary.panel!.edition).toBe('self-hosted');
    expect(summary.panel!.env).toBe('testing');
    // PHP_VERSION and app()->version(): this port's runtime is Node and Next.js.
    expect(summary.runtime!.node).toBe(process.versions.node);
    expect(summary.runtime!.next).toBe((JSON.parse(fs.readFileSync(path.join(process.cwd(), 'node_modules/next/package.json'), 'utf8')) as { version: string }).version);
    expect(summary.drivers).toMatchObject({ database: 'sqlite', queue: readConfig('queue.default'), mail: readConfig('mail.default'), sessions: readConfig('session.driver') });
    expect(health.database).toMatchObject({ ok: true, driver: 'sqlite' });
    expect(health.scheduler!.ok).toBe(true);
    expect(health.queue!.failed).toBe(0);
    expect(Number.isInteger(health.disk!.free_bytes)).toBe(true);
    expect(health.storage).toHaveProperty(['storage/logs']);
    expect(health.gateway).toMatchObject({ configured: true, reachable: true, status: 404 });

    const lines = files['laravel.log']!.replace(/\n+$/, '').split('\n');
    expect(lines).toHaveLength(SupportBundle.LOG_LINES);
    expect(lines[0]!.endsWith('line 101')).toBe(true);
    expect(lines.at(-1)!.endsWith('line 600')).toBe(true);
});

test('the gateway check says when it is unreachable or not set up', async () => {
    Http.swap(new Factory());
    Http.fake({
        '127.0.0.1:8090/*': () => {
            throw new ConnectionException('Connection refused');
        },
    });
    const bundle = new SupportBundle(new Redactor());

    expect(((await bundle.summary()).health as Bag).gateway).toMatchObject({ configured: true, reachable: false });

    config({ 'daemon.gateway_internal_url': null });
    expect(((await bundle.summary()).health as Bag).gateway).toStrictEqual({ configured: false });
    expect(((await bundle.summary()).health as Bag).scheduler).toStrictEqual({ ok: false, last_run: null });
});

test('no planted secret makes it into the bundle', async () => {
    await supportBundleSelfHosted();
    const appKey = 'base64:' + Buffer.from('planted-app-key-0123456789abcdef').toString('base64');
    config({
        'app.key': appKey,
        'app.url': 'https://admin:url-pass-4411@panel.example.com',
        'database.connections.pgsql.password': 'db-pass-hunter2-9f8e',
        'daemon.gateway_secret': 'gw-secret-5c2a1b9e77',
        'mail.mailers.smtp.password': 'mail-pw-0a9b8c7d',
        'services.acme.api_key': 'acme-key-1234567890',
    });
    const workspace = await WorkspaceFactory.new().create();

    const secrets = [
        appKey, 'planted-app-key', 'url-pass-4411', 'db-pass-hunter2-9f8e', 'gw-secret-5c2a1b9e77', 'mail-pw-0a9b8c7d', 'acme-key-1234567890',
        'plain-hunter2-xyz', 'eyJzdWIiOiIxMjM0NTY3ODkwIn0', 'sess-cookie-value-abc123', 'xsrf-value-def456', 'dsn-pass-777',
        'b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAMwAAAAtzc2gtZW', 'dGFpbC1jdXQta2V5LWJvZHkgZnJvbSBhIHByaXZhdGUga2V5', 'php-dump-token-555',
        'ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789', 'query-token-888', 'sk_live_abcdefghijklmnop1234', 'env-db-pass-321',
        'basic-auth-dXNlcjpwYXNz', 'json-array-cookie-1', 'json-array-cookie-2', 'redis-pass-6060', 'AKIAABCDEFGHIJKLMNOP',
        'nested-secret-7070', 'x-access-token-8080',
    ];

    fs.writeFileSync(
        logFile,
        [
            // The tail starts mid-key: only its body is left.
            'dGFpbC1jdXQta2V5LWJvZHkgZnJvbSBhIHByaXZhdGUga2V5IHRoYXQgd2FzIGN1dCBvZmY=',
            '[2026-11-30 10:00:00] production.INFO: Deploy finished for app 42',
            '[2026-11-30 10:00:01] production.ERROR: Login failed {"email":"vic@example.com","password":"plain-hunter2-xyz"}',
            '[2026-11-30 10:00:02] production.DEBUG: Authorization: Basic basic-auth-dXNlcjpwYXNz',
            '[2026-11-30 10:00:03] production.DEBUG: Sent with Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U',
            '[2026-11-30 10:00:04] production.DEBUG: Cookie: serveros_session=sess-cookie-value-abc123; XSRF-TOKEN=xsrf-value-def456',
            '[2026-11-30 10:00:05] production.ERROR: Could not connect to postgres://serveros:dsn-pass-777@db:5432/serveros',
            '[2026-11-30 10:00:06] production.ERROR: Wrote APP_KEY=' + appKey + ' and the key ' + appKey,
            '[2026-11-30 10:00:07] production.ERROR: Bad key -----BEGIN OPENSSH PRIVATE KEY-----',
            'b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAMwAAAAtzc2gtZW',
            '-----END OPENSSH PRIVATE KEY-----',
            "[2026-11-30 10:00:08] production.DEBUG: array ( 'api_token' => 'php-dump-token-555', 'name' => 'web' )",
            '[2026-11-30 10:00:09] production.DEBUG: Cloning with ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789',
            '[2026-11-30 10:00:10] production.DEBUG: GET https://hooks.example.com/deploy?token=query-token-888&page=2',
            '[2026-11-30 10:00:11] production.DEBUG: Stripe sk_live_abcdefghijklmnop1234 and AKIAABCDEFGHIJKLMNOP',
            '[2026-11-30 10:00:12] production.DEBUG: DB_PASSWORD=env-db-pass-321 X-Gateway-Secret: gw-secret-5c2a1b9e77',
            '[2026-11-30 10:00:13] production.DEBUG: Handed gw-secret-5c2a1b9e77 and db-pass-hunter2-9f8e and mail-pw-0a9b8c7d to a job',
            '[2026-11-30 10:00:14] production.DEBUG: {"headers":{"cookie":["json-array-cookie-1","json-array-cookie-2"]}}',
            '[2026-11-30 10:00:15] production.DEBUG: REDIS_URL=redis://:redis-pass-6060@cache:6379 sentry dsn: acme-key-1234567890',
            '[2026-11-30 10:00:16] production.DEBUG: {"config":{"credentials":{"user":"u","secret":"nested-secret-7070"}}}',
            '[2026-11-30 10:00:17] production.DEBUG: git clone https://x-access-token-8080@github.com/acme/app.git',
            '[2026-11-30 10:00:18] production.INFO: Backup of db finished',
        ].join('\n') + '\n',
    );

    const files = await supportBundleFiles(await actingAs(await owner(workspace)).get(workspace.url() + '/settings/support-bundle'));
    const everything = Object.values(files).join('\n');

    for (const secret of secrets) {
        expect(everything.includes(secret), `Leaked: ${secret}`).toBe(false);
    }
    for (const kept of ['Deploy finished for app 42', 'Backup of db finished', Redactor.MASK, "'name' => 'web'", 'vic@example.com']) {
        expect(files['laravel.log']).toContain(kept);
    }
    expect((JSON.parse(files['summary.json']!) as Record<string, Bag>).panel!.url).toBe('https://[redacted]@panel.example.com');
});

test('the redactor removes values by key name, however deep', () => {
    const clean = new Redactor().array({
        DB_PASSWORD: 'one',
        name: 'web',
        enabled: true,
        session_id: 'seven',
        serveros_session: 'eight',
        nested: { api_key: 'two', 'Client-Secret': 'three', list: { token: 'four' }, host: 'db' },
        dsn: 'mysql://root:five@db/app',
        url: 'redis://:six@cache:6379',
        empty_token: '',
    });

    expect(clean).toStrictEqual({
        DB_PASSWORD: '[redacted]',
        name: 'web',
        enabled: true,
        session_id: '[redacted]',
        serveros_session: '[redacted]',
        nested: { api_key: '[redacted]', 'Client-Secret': '[redacted]', list: { token: '[redacted]' }, host: 'db' },
        dsn: '[redacted]',
        url: 'redis://[redacted]@cache:6379',
        empty_token: '',
    });
    expect(Object.keys(clean)).toStrictEqual(['DB_PASSWORD', 'name', 'enabled', 'session_id', 'serveros_session', 'nested', 'dsn', 'url', 'empty_token']);
});

test('the general settings page offers the download only to the install admin', async () => {
    const workspace = await WorkspaceFactory.new().create();
    (await actingAs(await owner(workspace)).get(workspace.url() + '/settings/general')).assertInertia((page: AssertableInertia) => page.where('panelUpdate', null));

    await supportBundleSelfHosted();
    (await actingAs(await owner(workspace)).get(workspace.url() + '/settings/general')).assertInertia((page: AssertableInertia) => page.whereNot('panelUpdate', null));
});
