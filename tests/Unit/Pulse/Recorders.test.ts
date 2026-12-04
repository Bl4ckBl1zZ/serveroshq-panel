/**
 * Pulse's recorders (config/pulse.php), connected as in production by registerPulse(): what a
 * request, a reported exception, a queued and worked job, cache reads, queries, outgoing HTTP
 * requests and pulse:check write. Request rows are checked against PHP
 * (port/oracle/probes/PulseProbeTest.php, `pulse request recorders`).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { baseDb } from '@/server/db';
import { Cache } from '@/server/laravel/cache';
import { setConfig } from '@/server/laravel/config';
import { report } from '@/server/log';
import { Http } from '@/server/httpClient';
import { HttpException } from '@/server/http/responses';
import { Request } from '@/server/http/Request';
import { sentinel } from '@/server/http/middleware/framework/Sentinel';
import { Job, Worker } from '@/server/queue';
import { pulseCheck } from '@/server/support/Pulse/CheckCommand';
import { registerPulse } from '@/server/support/Pulse/boot';
import { Pulse } from '@/server/support/Pulse/Pulse';
import { RECORDERS, ServersDetection, normalizeOutgoingUrl, resolveRoutePath } from '@/server/support/Pulse/recorders';
import { UserFactory } from '@tests/factories';
import { actingAs, get, post, testRoute, travelTo } from '@tests/harness';
import type { CommandContext } from '@/server/console/Command';

const NOW = '2026-12-03T10:00:37Z';
const fixture = (name: string) => JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '../../fixtures/pulse', name), 'utf8'));
const md5 = (value: string) => crypto.createHash('md5').update(value).digest('hex');

let dispose: () => void = () => undefined;

beforeEach(async () => {
    setConfig({ 'pulse.enabled': true });
    Pulse.flush();
    Pulse.startRecording();
    dispose = await registerPulse({ http: true, interval: false });
});

afterEach(async () => {
    await Pulse.settle();
    dispose();
    Pulse.flush();
    ServersDetection.cpu(null);
    ServersDetection.memory(null);
    ServersDetection.storage(null);
});

const recorder = (name: string, values: Record<string, unknown>) => setConfig(Object.fromEntries(Object.entries(values).map(([k, v]) => [`pulse.recorders.${RECORDERS}${name}.${k}`, v])));

async function rows(table: 'pulse_entries' | 'pulse_aggregates' | 'pulse_values', types?: string[]): Promise<Record<string, unknown>[]> {
    let query = baseDb().selectFrom(table).selectAll().orderBy('id');
    if (types) query = query.where('type', 'in', types);
    return ((await query.execute()) as Record<string, unknown>[]).map(({ id: _id, ...rest }) => ({ ...rest, ...(table !== 'pulse_values' && typeof rest.value === 'string' ? { value: Number(rest.value) } : {}) }));
}

async function entries(type: string) {
    return (await rows('pulse_entries', [type])).map((r) => ({ key: r.key, value: r.value }));
}

test('a request writes the slow request, slow user request and user request rows PHP writes', async () => {
    travelTo(new Date(NOW));
    recorder('SlowRequests', { threshold: 0 });
    const user = await UserFactory.new().create();
    const types = ['slow_request', 'slow_user_request', 'user_request'];

    (await actingAs(user).get('/settings/profile')).assertOk();
    await Pulse.settle();
    await actingAs(user).get('/login');
    await Pulse.settle();
    await get('/nowhere-at-all');
    await Pulse.settle();

    // PHP's user had id 1: put this run's id in its place.
    const expected = fixture('pulse-requests.json');
    const swap = (r: Record<string, unknown>) => {
        const { id: _id, ...rest } = r;
        return rest.key === '1' ? { ...rest, key: String(user.id), key_hash: md5(String(user.id)) } : rest;
    };
    expect(await rows('pulse_entries', types)).toEqual(expected.pulse_entries.map(swap));
    expect(await rows('pulse_aggregates', types)).toEqual(expected.pulse_aggregates.map(swap));
});

test('requests under the threshold are not slow, and guests are not users', async () => {
    travelTo(new Date(NOW));
    await get('/login');
    await Pulse.settle();
    expect(await entries('slow_request')).toEqual([]);
    expect(await entries('user_request')).toEqual([]);
});

test('the route path carries the route domain and the action names the invoked method', () => {
    const req = { method: 'GET', route: { def: { uri: 'admin/pulse', action: 'Closure', domain: { cloud: 'app', 'self-hosted': 'app' } } } };
    expect(resolveRoutePath(req)).toEqual(['serveros.test/admin/pulse', 'Closure']);
    const invokable = { method: 'POST', route: { def: { uri: 'admin/return', action: 'App\\Http\\Controllers\\ImpersonationController', domain: { cloud: null, 'self-hosted': null } } } };
    expect(resolveRoutePath(invokable)).toEqual(['/admin/return', 'App\\Http\\Controllers\\ImpersonationController@__invoke']);
});

test('an ignored path is not recorded', async () => {
    travelTo(new Date(NOW));
    recorder('SlowRequests', { threshold: 0, ignore: ['#^/login$#'] });
    await get('/login');
    await Pulse.settle();
    expect(await entries('slow_request')).toEqual([]);
});

test('reported exceptions and uncaught ones are recorded once, with where they were thrown', async () => {
    travelTo(new Date(NOW));
    const t = Math.floor(new Date(NOW).getTime() / 1000);
    class Kaboom extends Error {
        static phpClass = 'App\\Exceptions\\Kaboom';
    }
    const error = new Kaboom('nope');
    report(error);
    report(error);
    testRoute('get', 'pulse-test/boom', () => {
        throw new TypeError('broken');
    });
    testRoute('get', 'pulse-test/missing', () => {
        throw new HttpException(404);
    });
    (await get('/pulse-test/boom')).assertStatus(500);
    (await get('/pulse-test/missing')).assertNotFound();
    await Pulse.settle();
    await Pulse.ingest();

    const recorded = (await entries('exception')).map((r) => ({ ...r, key: JSON.parse(String(r.key)) as [string, string] }));
    expect(recorded.map((r) => r.key[0]).sort()).toEqual(['App\\Exceptions\\Kaboom', 'TypeError']);
    for (const r of recorded) {
        expect(r.value).toBe(t);
        expect(r.key[1]).toMatch(/^tests\/Unit\/Pulse\/Recorders\.test\.ts:\d+$/);
    }
});

class PulsePing extends Job {
    static override phpClass = 'Tests\\Jobs\\PulsePing';
    override handle(): void {}
}

class PulseBoom extends Job {
    static override phpClass = 'Tests\\Jobs\\PulseBoom';
    override tries: number | null = 2;
    override handle(): void {
        throw new Error('boom');
    }
}

test('queued and worked jobs fill the queue buckets, slow jobs and the user who queued them', async () => {
    travelTo(new Date(NOW));
    setConfig({ 'queue.default': 'database' });
    recorder('SlowJobs', { threshold: 0 });
    const user = await UserFactory.new().create();
    testRoute('post', 'pulse-test/queue', async () => {
        await PulsePing.dispatch();
        return 'ok';
    });
    await actingAs(user).post('/pulse-test/queue');
    await PulseBoom.dispatch();
    await Pulse.settle();

    const worker = new Worker();
    expect(await worker.runNextJob('database', 'default')).toBe(true);
    expect(await worker.runNextJob('database', 'default')).toBe(true);
    await Pulse.settle();
    await Pulse.ingest();

    const counts = async (type: string) => (await rows('pulse_aggregates', [type])).filter((r) => r.period === 60).map((r) => ({ key: r.key, value: r.value }));
    expect(await counts('queued')).toEqual([{ key: 'database:default', value: 2 }]);
    expect(await counts('processing')).toEqual([{ key: 'database:default', value: 2 }]);
    expect(await counts('processed')).toEqual([{ key: 'database:default', value: 1 }]);
    expect(await counts('released')).toEqual([{ key: 'database:default', value: 1 }]);
    expect(await entries('queued')).toEqual([]);
    expect((await entries('slow_job')).map((r) => r.key)).toEqual(['Tests\\Jobs\\PulsePing', 'Tests\\Jobs\\PulseBoom']);
    expect(await entries('user_job')).toEqual([{ key: String(user.id), value: null }]);
});

test('cache reads count as hits and misses, grouped, minus the ignored keys', async () => {
    travelTo(new Date(NOW));
    const cache = Cache.store('array');
    await cache.get('k1');
    await cache.put('k1', 'v', 60);
    await cache.get('k1');
    await cache.get('job-exceptions:12');
    await cache.get('illuminate:queue:restart');
    await cache.many(['k1', 'k2']);
    await Pulse.ingest();

    expect((await entries('cache_hit')).map((r) => r.key)).toEqual(['k1', 'k1']);
    expect((await entries('cache_miss')).map((r) => r.key)).toEqual(['k1', 'job-exceptions:*', 'k2']);
});

test('slow queries are recorded, Pulse’s own are not', async () => {
    travelTo(new Date(NOW));
    recorder('SlowQueries', { threshold: 0 });
    await baseDb().selectFrom('users').select('id').execute();
    await Pulse.ingest();
    await Pulse.ingest();

    const sql = (await entries('slow_query')).map((r) => JSON.parse(String(r.key))[0] as string);
    expect(sql).toContain('select "id" from "users"');
    expect(sql.some((s) => s.includes('pulse_'))).toBe(false);
});

test('slow outgoing requests are recorded without the credentials in the URL', async () => {
    travelTo(new Date(NOW));
    recorder('SlowOutgoingRequests', { threshold: 0 });
    Http.fake({ '*': Http.response('ok') });
    await Http.get('https://user:secret@example.com/hook?x=1');
    await Pulse.ingest();

    expect((await entries('slow_outgoing_request')).map((r) => r.key)).toEqual(['["GET","https:\\/\\/example.com\\/hook?x=1"]']);
    expect(normalizeOutgoingUrl('https://example.com/a')).toBe('https://example.com/a');
});

test('pulse:check records the server every 15 seconds', async () => {
    travelTo(new Date(NOW));
    const t = Math.floor(new Date(NOW).getTime() / 1000);
    recorder('Servers', { server_name: 'Web One', directories: ['/'] });
    ServersDetection.cpu(() => 42);
    ServersDetection.memory(() => ({ total: 4096, used: 1024 }));
    ServersDetection.storage(() => ({ total: 100 * 1024 * 1024 * 1024, free: 60 * 1024 * 1024 * 1024 }));
    const cmd = { option: (name: string) => (name === 'once' ? true : null) } as unknown as CommandContext;

    expect(await pulseCheck(cmd)).toBe(0);
    ServersDetection.cpu(() => 99);
    await Pulse.beat({ time: t + 5, instance: 'other' });
    await Pulse.ingest();

    const system = (await rows('pulse_values', ['system'])).map((r) => ({ key: r.key, value: JSON.parse(String(r.value)) }));
    expect(system[0].key).toBe('web-one');
    expect(system).toHaveLength(1);
    const cpu = (await rows('pulse_aggregates', ['cpu'])).filter((r) => r.period === 60);
    // 42 then 99: SQLite divides the integers in the upsert, as with PHP's same SQL.
    expect(cpu.map((r) => [r.key, r.aggregate, r.value])).toEqual([['web-one', 'avg', 70]]);
    expect(system[0].value).toEqual({ name: 'Web One', cpu: 99, memory_used: 1024, memory_total: 4096, storage: [{ directory: '/', total: 102400, used: 40960 }] });
});

test('pulse:check takes one snapshot per instance in 15 seconds', async () => {
    travelTo(new Date(NOW));
    const t = Math.floor(new Date(NOW).getTime() / 1000);
    ServersDetection.cpu(() => 10);
    ServersDetection.memory(() => ({ total: 10, used: 5 }));
    ServersDetection.storage(() => null);
    await Pulse.beat({ time: t, instance: 'a' });
    ServersDetection.cpu(() => 90);
    await Pulse.beat({ time: t + 1, instance: 'a' });
    await Pulse.ingest();
    const cpu = (await rows('pulse_aggregates', ['cpu'])).filter((r) => r.period === 60);
    expect(cpu.map((r) => r.value)).toEqual([10]);
});

test('switched off, Pulse records nothing', async () => {
    dispose();
    setConfig({ 'pulse.enabled': false });
    dispose = await registerPulse({ http: true, interval: false });
    recorder('SlowRequests', { threshold: 0 });
    const user = await UserFactory.new().create();
    await actingAs(user).get('/settings/profile');
    Pulse.record('x', 'k');
    expect(Pulse.buffered()).toEqual([]);
    expect(await Pulse.ingest()).toBe(0);
    expect(await rows('pulse_entries')).toEqual([]);
});

test('Sentinel lets everything through outside local, and refuses a proxied public address in local', async () => {
    const next = async () => new (await import('@/server/http/responses')).HttpResponse('ok');
    setConfig({ 'app.env': 'production' });
    expect((await sentinel(new Request('https://serveros.test/admin/pulse'), next)).status).toBe(200);

    setConfig({ 'app.env': 'local' });
    expect((await sentinel(new Request('https://serveros.test/admin/pulse', { ip: '127.0.0.1' }), next)).status).toBe(200);
    const proxied = new Request('https://serveros.test/admin/pulse', { ip: '10.0.0.2' });
    proxied.setIp('8.8.8.8');
    await expect(sentinel(proxied, next)).rejects.toMatchObject({ status: 401 });
});

test('a post through the kernel is recorded as its route, not its URL', async () => {
    travelTo(new Date(NOW));
    recorder('SlowRequests', { threshold: 0 });
    testRoute('post', 'pulse-test/items/{item}', () => 'ok', { action: 'App\\Http\\Controllers\\ItemController@store' });
    await post('/pulse-test/items/5');
    await Pulse.settle();
    expect((await entries('slow_request')).map((r) => JSON.parse(String(r.key)))).toEqual([['POST', '/pulse-test/items/{item}', 'App\\Http\\Controllers\\ItemController@store']]);
});
