/**
 * Laravel\Pulse\Storage\DatabaseStorage: writes entries to `pulse_entries`, pre-aggregates them
 * into `pulse_aggregates` buckets (1 hour, 6 hours, 24 hours and 7 days, the period in minutes)
 * and upserts values into `pulse_values`; reads back what the dashboard cards show.
 *
 * Same rows and the same SQL as PHP (port/oracle/probes/PulseProbeTest.php): on SQLite the
 * `key_hash` (md5 of the key) is written by hand, on PostgreSQL and MySQL it is a generated column.
 */
import crypto from 'node:crypto';
import { sql, type RawBuilder } from 'kysely';
import { connectionDb, connectionDriver, connectionTransaction } from '@/server/db/connections';
import { config } from '@/server/laravel/config';
import { nowMs } from '@/server/laravel/clock';
import { Entry, type Aggregation, type Value } from './Entry';

export type Interval = { totalSeconds: number };

/** CarbonInterval::hours(n). */
export const hours = (n: number): Interval => ({ totalSeconds: n * 3600 });

export interface AggregateRow {
    key: string | null;
    [aggregate: string]: number | string | null;
}

export interface ValueRow {
    timestamp: number;
    key: string;
    value: string;
}

/** key => type => 'Y-m-d H:i:s' => value (null where there is no reading). */
export type Graph = Record<string, Record<string, Record<string, number | null>>>;

const ALLOWED: Aggregation[] = ['count', 'min', 'max', 'sum', 'avg'];

type Driver = 'sqlite' | 'pgsql' | 'mysql' | 'mariadb';

function nowSeconds(): number {
    return Math.floor(nowMs() / 1000);
}

/** Carbon's toDateTimeString() in UTC. */
export function dateTimeString(timestamp: number): string {
    return new Date(timestamp * 1000).toISOString().slice(0, 19).replace('T', ' ');
}

function md5(value: string): string {
    return crypto.createHash('md5').update(value, 'utf8').digest('hex');
}

/** A number from what the driver gave back (pg and mysql answer decimals and sums as strings). */
function num(value: unknown): number | null {
    if (value === null || value === undefined) return null;
    if (typeof value === 'number') return value;
    if (typeof value === 'bigint') return Number(value);
    const n = Number(value);
    return Number.isNaN(n) ? null : n;
}

/** CarbonInterval::fromString('7 days') in milliseconds (the units Pulse's `keep` setting uses). */
export function intervalMs(spec: string): number {
    const units: Record<string, number> = {
        ms: 1,
        millisecond: 1,
        s: 1000,
        sec: 1000,
        second: 1000,
        m: 60_000,
        min: 60_000,
        minute: 60_000,
        h: 3_600_000,
        hour: 3_600_000,
        d: 86_400_000,
        day: 86_400_000,
        w: 604_800_000,
        week: 604_800_000,
        month: 2_592_000_000,
        y: 31_536_000_000,
        year: 31_536_000_000,
    };
    let total = 0;
    for (const m of String(spec).toLowerCase().matchAll(/(\d+(?:\.\d+)?)\s*([a-z]+)/g)) {
        const unit = Object.hasOwn(units, m[2]) ? m[2] : m[2].replace(/s$/, '');
        total += Number(m[1]) * (Object.hasOwn(units, unit) ? units[unit] : 0);
    }
    return total;
}

export class DatabaseStorage {
    protected connectionName(): string | null {
        const name = config<string | null>('pulse.storage.database.connection', null);
        return name === null || name === undefined || name === '' ? null : String(name);
    }

    protected driver(): Driver {
        return connectionDriver(this.connectionName()) as Driver;
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    protected db(): any {
        return connectionDb(this.connectionName());
    }

    protected chunkSize(): number {
        return Number(config('pulse.storage.database.chunk', 1000)) || 1000;
    }

    protected requiresManualKeyHash(): boolean {
        return this.driver() === 'sqlite';
    }

    /** Grammar::wrap for a column (or table.column). */
    protected wrap(value: string): string {
        const q = this.driver() === 'mysql' || this.driver() === 'mariadb' ? '`' : '"';
        return value
            .split('.')
            .map((part) => `${q}${part.split(q).join(q + q)}${q}`)
            .join('.');
    }

    /** `(a) union all (b)`, or SQLite's `select * from (a) union all select * from (b)`. */
    protected unionAll(parts: string[]): string {
        if (this.driver() === 'sqlite') return parts.map((p) => `select * from (${p})`).join(' union all ');
        return parts.map((p) => `(${p})`).join(' union all ');
    }

    protected raw(query: string, bindings: unknown[]): RawBuilder<Record<string, unknown>> {
        const strings = query.split('?');
        if (strings.length - 1 !== bindings.length) throw new Error('Pulse: binding count does not match the query.');
        return sql<Record<string, unknown>>(Object.assign([...strings], { raw: [...strings] }) as unknown as TemplateStringsArray, ...bindings);
    }

    protected async select(query: string, bindings: unknown[]): Promise<Record<string, unknown>[]> {
        const result = await this.raw(query, bindings).execute(this.db());
        return result.rows;
    }

    // ------------------------------------------------------------------ writes

    async store(items: (Entry | Value)[]): Promise<void> {
        if (items.length === 0) return;
        const entries = items.filter((item): item is Entry => item instanceof Entry);
        const values = items.filter((item): item is Value => !(item instanceof Entry));
        const manual = this.requiresManualKeyHash();
        const withHash = <T extends { key: string }>(attributes: T): T & { key_hash?: string } => (manual ? { ...attributes, key_hash: md5(attributes.key) } : attributes);

        const entryRows = entries.filter((e) => !e.isOnlyBuckets()).map((e) => withHash(e.attributes()));
        const byAggregation: Record<Aggregation, Entry[]> = { count: [], min: [], max: [], sum: [], avg: [] };
        for (const entry of entries) for (const aggregation of entry.aggregations()) byAggregation[aggregation].push(entry);

        const counts = this.preaggregate(byAggregation.count, 'count', (aggregate) => ({ ...aggregate, value: Number(aggregate.value ?? 0) + 1 }));
        const minimums = this.preaggregate(byAggregation.min, 'min', (aggregate, entry) => ({
            ...aggregate,
            value: aggregate.value === undefined || aggregate.value === null ? entry.value : Math.trunc(Math.min(Number(aggregate.value), Number(entry.value))),
        }));
        const maximums = this.preaggregate(byAggregation.max, 'max', (aggregate, entry) => ({
            ...aggregate,
            value: aggregate.value === undefined || aggregate.value === null ? entry.value : Math.trunc(Math.max(Number(aggregate.value), Number(entry.value))),
        }));
        const sums = this.preaggregate(byAggregation.sum, 'sum', (aggregate, entry) => ({ ...aggregate, value: Number(aggregate.value ?? 0) + Number(entry.value) }));
        const averages = this.preaggregate(byAggregation.avg, 'avg', (aggregate, entry) => ({
            ...aggregate,
            value:
                aggregate.value === undefined || aggregate.value === null
                    ? entry.value
                    : (Number(aggregate.value) * Number(aggregate.count) + Number(entry.value)) / (Number(aggregate.count) + 1),
            count: Number(aggregate.count ?? 0) + 1,
        }));
        const valueRows = this.collapseValues(values).map((v) => withHash(v.attributes()));

        const chunk = <T>(rows: T[]): T[][] => {
            const size = this.chunkSize();
            const out: T[][] = [];
            for (let i = 0; i < rows.length; i += size) out.push(rows.slice(i, i + size));
            return out;
        };

        await connectionTransaction(this.connectionName(), async () => {
            for (const rows of chunk(entryRows)) await this.db().insertInto('pulse_entries').values(rows).execute();
            for (const rows of chunk(counts)) await this.upsertAggregate(rows, 'count');
            for (const rows of chunk(minimums)) await this.upsertAggregate(rows, 'min');
            for (const rows of chunk(maximums)) await this.upsertAggregate(rows, 'max');
            for (const rows of chunk(sums)) await this.upsertAggregate(rows, 'sum');
            for (const rows of chunk(averages)) await this.upsertAggregate(rows, 'avg');
            for (const rows of chunk(valueRows)) await this.upsertValues(rows);
        });
    }

    protected async upsertAggregate(rows: Record<string, unknown>[], aggregate: Aggregation): Promise<void> {
        const driver = this.driver();
        const current = this.wrap('pulse_aggregates.value');
        const currentCount = this.wrap('pulse_aggregates.count');
        const mysql = driver === 'mysql' || driver === 'mariadb';
        const valueExpr = (() => {
            switch (aggregate) {
                case 'count':
                case 'sum':
                    return mysql ? '`value` + values(`value`)' : `${current} + "excluded"."value"`;
                case 'min':
                    return mysql ? 'least(`value`, values(`value`))' : driver === 'pgsql' ? `least(${current}, "excluded"."value")` : `min(${current}, "excluded"."value")`;
                case 'max':
                    return mysql ? 'greatest(`value`, values(`value`))' : driver === 'pgsql' ? `greatest(${current}, "excluded"."value")` : `max(${current}, "excluded"."value")`;
                case 'avg':
                    return mysql
                        ? '(`value` * `count` + (values(`value`) * values(`count`))) / (`count` + values(`count`))'
                        : `(${current} * ${currentCount} + ("excluded"."value" * "excluded"."count")) / (${currentCount} + "excluded"."count")`;
            }
        })();
        const set: Record<string, RawBuilder<unknown>> = { value: sql.raw(valueExpr) };
        if (aggregate === 'avg') set.count = sql.raw(mysql ? '`count` + values(`count`)' : `${currentCount} + "excluded"."count"`);
        const insert = this.db().insertInto('pulse_aggregates').values(rows);
        if (mysql) {
            await insert.onDuplicateKeyUpdate(set).execute();
            return;
        }
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        await insert.onConflict((oc: any) => oc.columns(['bucket', 'period', 'type', 'aggregate', 'key_hash']).doUpdateSet(set)).execute();
    }

    protected async upsertValues(rows: Record<string, unknown>[]): Promise<void> {
        const driver = this.driver();
        const insert = this.db().insertInto('pulse_values').values(rows);
        if (driver === 'mysql' || driver === 'mariadb') {
            await insert.onDuplicateKeyUpdate({ timestamp: sql.raw('values(`timestamp`)'), value: sql.raw('values(`value`)') }).execute();
            return;
        }
        await insert
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            .onConflict((oc: any) => oc.columns(['type', 'key_hash']).doUpdateSet({ timestamp: sql.raw('"excluded"."timestamp"'), value: sql.raw('"excluded"."value"') }))
            .execute();
    }

    /** The 1 hour, 6 hours, 24 hours and 7 days periods, in minutes. */
    protected periods(): number[] {
        return [60, 360, 1440, 10080];
    }

    protected preaggregate(entries: Entry[], aggregate: Aggregation, callback: (aggregate: Record<string, unknown>, entry: Entry) => Record<string, unknown>): Record<string, unknown>[] {
        const aggregates = new Map<string, Record<string, unknown>>();
        const now = nowSeconds();
        for (const entry of entries) {
            for (const period of this.periods()) {
                // Exclude entries that would be trimmed.
                if (entry.timestamp < now - period * 60) continue;
                const bucket = Math.floor(entry.timestamp / period) * period;
                const key = `${entry.type}:${period}:${bucket}:${entry.key}`;
                const existing = aggregates.get(key);
                if (existing === undefined) {
                    const row = callback({ bucket, period, type: entry.type, aggregate, key: entry.key }, entry);
                    if (this.requiresManualKeyHash()) row.key_hash = md5(entry.key);
                    aggregates.set(key, row);
                } else {
                    aggregates.set(key, callback(existing, entry));
                }
            }
        }
        return [...aggregates.values()];
    }

    /** The last value per type and key wins (PHP: reverse()->unique()). */
    protected collapseValues(values: Value[]): Value[] {
        const seen = new Set<string>();
        const out: Value[] = [];
        for (const value of [...values].reverse()) {
            const id = JSON.stringify([value.key, value.type]);
            if (seen.has(id)) continue;
            seen.add(id);
            out.push(value);
        }
        return out;
    }

    /** Delete what is older than `pulse.storage.trim.keep` (at most 7 days) and buckets past their period. */
    async trim(): Promise<void> {
        const now = nowMs();
        const keep = String(config('pulse.storage.trim.keep') ?? '7 days');
        let before = now - Math.trunc(intervalMs(keep));
        const sevenDays = now - 7 * 86_400_000;
        if (sevenDays > before) before = sevenDays;
        const beforeSeconds = Math.floor(before / 1000);
        const db = this.db();
        await db.deleteFrom('pulse_values').where('timestamp', '<=', beforeSeconds).execute();
        await db.deleteFrom('pulse_entries').where('timestamp', '<=', beforeSeconds).execute();
        const periods = (await db.selectFrom('pulse_aggregates').select('period').distinct().execute()) as { period: number | string }[];
        for (const { period } of periods) {
            const minutes = Number(period);
            await db
                .deleteFrom('pulse_aggregates')
                .where('period', '=', minutes)
                .where('bucket', '<=', Math.max(Math.floor(now / 1000) - minutes * 60, beforeSeconds))
                .execute();
        }
    }

    /** Delete everything, or the given types. */
    async purge(types: string[] | null = null): Promise<void> {
        const db = this.db();
        for (const table of ['pulse_values', 'pulse_entries', 'pulse_aggregates']) {
            if (types === null) await db.deleteFrom(table).execute();
            else if (types.length > 0) await db.deleteFrom(table).where('type', 'in', types).execute();
        }
    }

    // ------------------------------------------------------------------ reads

    /** The values of a type, keyed by key. */
    async values(type: string, keys: string[] | null = null): Promise<Map<string, ValueRow>> {
        let query = `select ${this.wrap('timestamp')}, ${this.wrap('key')}, ${this.wrap('value')} from ${this.wrap('pulse_values')} where ${this.wrap('type')} = ?`;
        const bindings: unknown[] = [type];
        if (keys !== null && keys.length > 0) {
            query += ` and ${this.wrap('key')} in (${keys.map(() => '?').join(', ')})`;
            bindings.push(...keys);
        }
        const rows = await this.select(query, bindings);
        const out = new Map<string, ValueRow>();
        for (const row of rows) out.set(String(row.key), { timestamp: Number(row.timestamp), key: String(row.key), value: String(row.value) });
        return out;
    }

    /** 60 points per type and key over the interval. */
    async graph(types: string[], aggregate: string, interval: Interval): Promise<Graph> {
        if (!ALLOWED.includes(aggregate as Aggregation)) {
            throw new Error(`Invalid aggregate type [${aggregate}], allowed types: [${ALLOWED.join(', ')}].`);
        }
        const now = nowSeconds();
        const period = interval.totalSeconds / 60;
        const maxDataPoints = 60;
        const secondsPerPeriod = interval.totalSeconds / maxDataPoints;
        const currentBucket = Math.floor(now / secondsPerPeriod) * secondsPerPeriod;
        const firstBucket = currentBucket - (maxDataPoints - 1) * secondsPerPeriod;
        const padding = (): Record<string, number | null> => {
            const out: Record<string, number | null> = {};
            for (let i = 0; i < maxDataPoints; i++) out[dateTimeString(firstBucket + i * secondsPerPeriod)] = null;
            return out;
        };
        const w = (c: string) => this.wrap(c);
        const rows = await this.select(
            `select ${w('bucket')}, ${w('type')}, ${w('key')}, ${w('value')} from ${w('pulse_aggregates')} where ${w('type')} in (${types.map(() => '?').join(', ')}) and ${w('aggregate')} = ? and ${w('period')} = ? and ${w('bucket')} >= ? order by ${w('bucket')} asc`,
            [...types, aggregate, period, firstBucket],
        );
        const byKey = new Map<string, Record<string, unknown>[]>();
        for (const row of rows) {
            const key = String(row.key);
            if (!byKey.has(key)) byKey.set(key, []);
            byKey.get(key)!.push(row);
        }
        const out: Graph = {};
        for (const key of [...byKey.keys()].sort(phpSortKeys)) {
            const graph: Record<string, Record<string, number | null>> = {};
            for (const type of types) graph[type] = padding();
            for (const row of byKey.get(key)!) {
                const type = String(row.type);
                graph[type] ??= padding();
                graph[type][dateTimeString(Number(row.bucket))] = num(row.value);
            }
            out[key] = graph;
        }
        return out;
    }

    /** The bounds of the interval: the tail read from entries, the rest from whole buckets. */
    protected window(interval: Interval): { period: number; windowStart: number; oldestBucket: number } {
        const now = nowSeconds();
        const period = interval.totalSeconds / 60;
        const windowStart = Math.trunc(now - interval.totalSeconds + 1);
        const currentBucket = Math.floor(now / period) * period;
        const oldestBucket = currentBucket - interval.totalSeconds + period;
        return { period, windowStart, oldestBucket };
    }

    /** Aggregates of one type per key, ordered by one of them. */
    async aggregate(type: string, aggregates: string | string[], interval: Interval, orderBy: string | null = null, direction: 'asc' | 'desc' = 'desc', limit = 101): Promise<AggregateRow[]> {
        const list = Array.isArray(aggregates) ? aggregates : [aggregates];
        const invalid = list.filter((a) => !ALLOWED.includes(a as Aggregation));
        if (invalid.length > 0) throw new Error(`Invalid aggregate type(s) [${invalid.join(', ')}], allowed types: [${ALLOWED.join(', ')}].`);
        const order = orderBy ?? list[0];
        const w = (c: string) => this.wrap(c);
        const { period, windowStart, oldestBucket } = this.window(interval);
        const bindings: unknown[] = [];

        const outer = { count: 'sum', min: 'min', max: 'max', sum: 'sum', avg: 'avg' } as Record<string, string>;
        const tailFn = { count: 'count(*)', min: `min(${w('value')})`, max: `max(${w('value')})`, sum: `sum(${w('value')})`, avg: `avg(${w('value')})` } as Record<string, string>;
        const bucketFn = { count: `sum(${w('value')})`, min: `min(${w('value')})`, max: `max(${w('value')})`, sum: `sum(${w('value')})`, avg: `avg(${w('value')})` } as Record<string, string>;

        const tail = `select ${w('key_hash')}, ${list.map((a) => `${tailFn[a]} as ${w(a)}`).join(', ')} from ${w('pulse_entries')} where ${w('type')} = ? and ${w('timestamp')} >= ? and ${w('timestamp')} <= ? group by ${w('key_hash')}`;
        bindings.push(type, windowStart, oldestBucket - 1);
        const buckets = list.map((current) => {
            bindings.push(period, type, current, oldestBucket);
            return `select ${w('key_hash')}, ${list.map((a) => (a === current ? `${bucketFn[a]} as ${w(a)}` : `null as ${w(a)}`)).join(', ')} from ${w('pulse_aggregates')} where ${w('period')} = ? and ${w('type')} = ? and ${w('aggregate')} = ? and ${w('bucket')} >= ? group by ${w('key_hash')}`;
        });
        const results = this.unionAll([tail, ...buckets]);
        const aggregated = `select ${w('key_hash')}, ${list.map((a) => `${outer[a]}(${w(a)}) as ${w(a)}`).join(', ')} from (${results}) as ${w('results')} group by ${w('key_hash')} order by ${w(order)} ${direction === 'asc' ? 'asc' : 'desc'} limit ${Math.trunc(limit)}`;
        const query = `select (select ${w('key')} from ${w('pulse_entries')} as ${w('keys')} where ${w('keys.key_hash')} = ${w('aggregated.key_hash')} limit 1) as ${w('key')}, ${list.map((a) => w(a)).join(', ')} from (${aggregated}) as ${w('aggregated')}`;
        const rows = await this.select(query, bindings);
        return rows.map((row) => {
            const out: AggregateRow = { key: row.key === null || row.key === undefined ? null : String(row.key) };
            for (const a of list) out[a] = num(row[a]);
            return out;
        });
    }

    /** One aggregate of several types per key (cache hits and misses per key). */
    async aggregateTypes(types: string | string[], aggregate: string, interval: Interval, orderBy: string | null = null, direction: 'asc' | 'desc' = 'desc', limit = 101): Promise<AggregateRow[]> {
        if (!ALLOWED.includes(aggregate as Aggregation)) throw new Error(`Invalid aggregate type [${aggregate}], allowed types: [${ALLOWED.join(', ')}].`);
        const list = Array.isArray(types) ? types : [types];
        const order = orderBy ?? list[0];
        const w = (c: string) => this.wrap(c);
        const { period, windowStart, oldestBucket } = this.window(interval);
        const bindings: unknown[] = [];
        const outer = aggregate === 'count' ? 'sum' : aggregate;
        const tailFn = (t: string) => {
            bindings.push(t);
            return aggregate === 'count' ? `count(case when (${w('type')} = ?) then true else null end)` : `${aggregate}(case when (${w('type')} = ?) then ${w('value')} else null end)`;
        };
        const bucketFn = (t: string) => {
            bindings.push(t);
            return `${aggregate === 'count' ? 'sum' : aggregate}(case when (${w('type')} = ?) then ${w('value')} else null end)`;
        };
        const tailColumns = list.map((t) => `${tailFn(t)} as ${w(t)}`).join(', ');
        bindings.push(...list, windowStart, oldestBucket - 1);
        const tail = `select ${w('key_hash')}, ${tailColumns} from ${w('pulse_entries')} where ${w('type')} in (${list.map(() => '?').join(', ')}) and ${w('timestamp')} >= ? and ${w('timestamp')} <= ? group by ${w('key_hash')}`;
        const bucketColumns = list.map((t) => `${bucketFn(t)} as ${w(t)}`).join(', ');
        bindings.push(period, ...list, aggregate, oldestBucket);
        const bucket = `select ${w('key_hash')}, ${bucketColumns} from ${w('pulse_aggregates')} where ${w('period')} = ? and ${w('type')} in (${list.map(() => '?').join(', ')}) and ${w('aggregate')} = ? and ${w('bucket')} >= ? group by ${w('key_hash')}`;
        const results = this.unionAll([tail, bucket]);
        const aggregated = `select ${w('key_hash')}, ${list.map((t) => `${outer}(${w(t)}) as ${w(t)}`).join(', ')} from (${results}) as ${w('results')} group by ${w('key_hash')} order by ${w(order)} ${direction === 'asc' ? 'asc' : 'desc'} limit ${Math.trunc(limit)}`;
        const query = `select (select ${w('key')} from ${w('pulse_entries')} as ${w('keys')} where ${w('keys.key_hash')} = ${w('aggregated.key_hash')} limit 1) as ${w('key')}, ${list.map((t) => w(t)).join(', ')} from (${aggregated}) as ${w('aggregated')}`;
        const rows = await this.select(query, bindings);
        return rows.map((row) => {
            const out: AggregateRow = { key: row.key === null || row.key === undefined ? null : String(row.key) };
            for (const t of list) out[t] = num(row[t]);
            return out;
        });
    }

    /** The total of one aggregate: per type for a list of types, a number for one type. */
    async aggregateTotal(types: string | string[], aggregate: string, interval: Interval): Promise<number | Record<string, number | null>> {
        if (!ALLOWED.includes(aggregate as Aggregation)) throw new Error(`Invalid aggregate type [${aggregate}], allowed types: [${ALLOWED.join(', ')}].`);
        const w = (c: string) => this.wrap(c);
        const { period, windowStart, oldestBucket } = this.window(interval);
        const many = Array.isArray(types);
        const list = many ? types : [types];
        const typeWhere = many ? `${w('type')} in (${list.map(() => '?').join(', ')})` : `${w('type')} = ?`;
        const tailFn = { count: 'count(*)', min: `min(${w('value')})`, max: `max(${w('value')})`, sum: `sum(${w('value')})`, avg: `avg(${w('value')})` }[aggregate as Aggregation];
        const bucketFn = { count: `sum(${w('value')})`, min: `min(${w('value')})`, max: `max(${w('value')})`, sum: `sum(${w('value')})`, avg: `avg(${w('value')})` }[aggregate as Aggregation];
        const outerFn = { count: `sum(${w('count')})`, min: `min(${w('min')})`, max: `max(${w('max')})`, sum: `sum(${w('sum')})`, avg: `avg(${w('avg')})` }[aggregate as Aggregation];
        const tail = `select ${w('type')}, ${tailFn} as ${w(aggregate)} from ${w('pulse_entries')} where ${typeWhere} and ${w('timestamp')} >= ? and ${w('timestamp')} <= ? group by ${w('type')}`;
        const bucket = `select ${w('type')}, ${bucketFn} as ${w(aggregate)} from ${w('pulse_aggregates')} where ${w('period')} = ? and ${typeWhere} and ${w('aggregate')} = ? and ${w('bucket')} >= ? group by ${w('type')}`;
        const bindings = [...list, windowStart, oldestBucket - 1, period, ...list, aggregate, oldestBucket];
        const child = `from (${this.unionAll([tail, bucket])}) as ${w('child')} group by ${w('type')}`;
        if (many) {
            const rows = await this.select(`select ${w('type')}, ${outerFn} as ${w(aggregate)} ${child}`, bindings);
            const out: Record<string, number | null> = {};
            for (const row of rows) out[String(row.type)] = num(row[aggregate]);
            return out;
        }
        const rows = await this.select(`select ${outerFn} as ${w(aggregate)} ${child} limit 1`, bindings);
        return num(rows[0]?.[aggregate]) ?? 0;
    }
}

/** Collection::sortKeys() (PHP's default sort: numeric strings compare as numbers). */
function phpSortKeys(a: string, b: string): number {
    const numeric = /^-?\d+(\.\d+)?$/;
    if (numeric.test(a) && numeric.test(b)) return Number(a) - Number(b);
    return a < b ? -1 : a > b ? 1 : 0;
}
