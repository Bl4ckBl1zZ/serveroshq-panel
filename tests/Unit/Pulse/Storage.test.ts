/**
 * Pulse's database storage against PHP (fixtures from port/oracle/probes/PulseProbeTest.php):
 * the rows one ingest writes, what the dashboard's read queries answer, and trimming.
 */
import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { baseDb } from '@/server/db';
import { hours } from '@/server/support/Pulse/DatabaseStorage';
import { Pulse } from '@/server/support/Pulse/Pulse';
import { travelTo } from '@tests/harness';

const fixture = (name: string) => JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '../../fixtures/pulse', name), 'utf8'));

/** PHP's json_encode() of a list of strings (escaped slashes and \u escapes). */
const phpJson = (value: unknown) =>
    JSON.stringify(value)
        .replace(/\//g, '\\/')
        .replace(/[\u0080-￿]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));

const NOW = '2026-12-03T10:00:37Z';

function seed(t: number): void {
    Pulse.record('slow_request', phpJson(['GET', '/über/x', 'Closure']), 1500, t - 30).max().count();
    Pulse.record('slow_request', phpJson(['GET', '/über/x', 'Closure']), 2500, t - 10).max().count();
    Pulse.record('slow_request', phpJson(['POST', 'serveros.test/login', 'App\\Http\\Controllers\\X@store']), 1200, t - 7200).max().count();
    Pulse.record('slow_request', phpJson(['GET', '/old', 'Closure']), 3000, t - 3 * 86400).max().count();
    Pulse.record('cpu', 'srv-1', 50, t).avg().onlyBuckets();
    Pulse.record('cpu', 'srv-1', 71, t - 5).avg().onlyBuckets();
    Pulse.record('memory', 'srv-1', 2048, t - 5).avg().onlyBuckets();
    Pulse.record('cpu', 'srv-1', 20, t - 4000).avg().onlyBuckets();
    for (const i of [0, 1, 2]) Pulse.record('user_request', '1', null, t - i).count();
    Pulse.record('user_request', '2', null, t - 4000).count();
    Pulse.record('cache_hit', 'k1', null, t).count();
    Pulse.record('cache_hit', 'k1', null, t - 100).count();
    Pulse.record('cache_miss', 'k1', null, t).count();
    Pulse.record('cache_miss', 'k2', null, t - 4000).count();
    Pulse.record('processed', 'database:default', null, t).count().onlyBuckets();
    Pulse.record('queued', 'database:default', null, t - 61).count().onlyBuckets();
    Pulse.record('x', 'k', 5, t).sum().min().max();
    Pulse.record('x', 'k', 3, t).sum().min().max();
    Pulse.record('plain', 'k', 9, t);
    Pulse.set('system', 'srv-1', phpJson({ name: 'srv 1', cpu: 1 }), t - 20);
    Pulse.set('system', 'srv-1', phpJson({ name: 'srv 1', cpu: 50 }), t);
    Pulse.set('system', 'srv-2', '{"name":"two"}', t - 100);
}

/** The rows of the three tables, without ids (SQLite spends ids on upserts that update). */
async function tables() {
    const rows = async (table: 'pulse_entries' | 'pulse_aggregates' | 'pulse_values') =>
        ((await baseDb().selectFrom(table).selectAll().orderBy('id').execute()) as Record<string, unknown>[]).map(({ id: _id, ...rest }) => ({ ...rest, ...('value' in rest && typeof rest.value === 'string' && table !== 'pulse_values' ? { value: Number(rest.value) } : {}) }));
    return { pulse_entries: await rows('pulse_entries'), pulse_aggregates: await rows('pulse_aggregates'), pulse_values: await rows('pulse_values') };
}

const withoutIds = (rows: Record<string, unknown>[]) => rows.map(({ id: _id, ...rest }) => rest);

test('one ingest writes the entries, buckets and values PHP writes', async () => {
    travelTo(new Date(NOW));
    const expected = fixture('pulse-storage.json');
    const t = Math.floor(new Date(NOW).getTime() / 1000);
    expect(t).toBe(expected.now);
    Pulse.flush();
    seed(t);
    await Pulse.ingest();

    const actual = await tables();
    expect(actual.pulse_entries).toEqual(withoutIds(expected.pulse_entries));
    expect(actual.pulse_aggregates).toEqual(withoutIds(expected.pulse_aggregates));
    expect(actual.pulse_values).toEqual(withoutIds(expected.pulse_values));
});

test('the read queries answer what PHP answers for each period', async () => {
    travelTo(new Date(NOW));
    const expected = fixture('pulse-reads.json');
    Pulse.flush();
    seed(Math.floor(new Date(NOW).getTime() / 1000));
    await Pulse.ingest();

    for (const [label, n] of [['1h', 1], ['6h', 6], ['24h', 24], ['7d', 168]] as const) {
        const interval = hours(n);
        const want = expected[label];
        expect(await Pulse.aggregate('slow_request', ['max', 'count'], interval, 'max'), `${label} aggregate max`).toEqual(want.aggregate_max);
        expect(await Pulse.aggregate('slow_request', ['max', 'count'], interval, 'count'), `${label} aggregate count`).toEqual(want.aggregate_count);
        expect(await Pulse.aggregate('user_request', 'count', interval, null, 'desc', 10), `${label} aggregate user`).toEqual(want.aggregate_user);
        expect(await Pulse.aggregate('x', ['sum', 'min', 'max'], interval), `${label} aggregate x`).toEqual(want.aggregate_x);
        expect(await Pulse.aggregateTypes(['cache_hit', 'cache_miss'], 'count', interval), `${label} aggregate types`).toEqual(want.aggregate_types);
        expect(await Pulse.aggregateTotal(['cache_hit', 'cache_miss'], 'count', interval), `${label} total`).toEqual(want.aggregate_total);
        expect(await Pulse.aggregateTotal('user_request', 'count', interval), `${label} total single`).toEqual(want.aggregate_total_single);
        expect(await Pulse.graph(['cpu', 'memory'], 'avg', interval), `${label} graph cpu`).toEqual(want.graph_cpu);
        expect(await Pulse.graph(['queued', 'processing', 'processed', 'released', 'failed'], 'count', interval), `${label} graph queues`).toEqual(want.graph_queues);
    }
    expect(Object.fromEntries(await Pulse.values('system'))).toEqual(expected.values);
    expect(Object.fromEntries(await Pulse.values('system', ['srv-2']))).toEqual(expected.values_keys);
    expect([...(await Pulse.values('system')).keys()]).toEqual(Object.keys(expected.values));
});

test('trimming keeps what PHP keeps', async () => {
    travelTo(new Date(NOW));
    Pulse.flush();
    seed(Math.floor(new Date(NOW).getTime() / 1000));
    await Pulse.ingest();
    travelTo(new Date(new Date(NOW).getTime() + 2 * 3600_000));
    await Pulse.trim();

    const expected = fixture('pulse-trim.json');
    const actual = await tables();
    expect(actual.pulse_entries).toEqual(withoutIds(expected.pulse_entries));
    expect(actual.pulse_aggregates).toEqual(withoutIds(expected.pulse_aggregates));
    expect(actual.pulse_values).toEqual(withoutIds(expected.pulse_values));
});

test('values are upserted by type and key, and purge empties the tables', async () => {
    travelTo(new Date(NOW));
    Pulse.flush();
    Pulse.set('system', 'a', 'one');
    await Pulse.ingest();
    Pulse.set('system', 'a', 'two');
    await Pulse.ingest();
    expect([...(await Pulse.values('system')).values()].map((v) => v.value)).toEqual(['two']);

    await Pulse.purge(['system']);
    expect((await Pulse.values('system')).size).toBe(0);
});

test('an ingest with nothing buffered stores nothing', async () => {
    Pulse.flush();
    expect(await Pulse.ingest()).toBe(0);
});
