/**
 * App\Models\TrafficRollup (app/Models/TrafficRollup.php), table `traffic_rollups`.
 *
 * Per-minute visit counts from a machine's proxy logs (`seconds` = 60), rolled up
 * into hours (`seconds` = 3600). `paths` and `referrers` are JSON lists of
 * [name, count] pairs, written like PHP's json_encode (unescaped slashes and unicode).
 * Site keys are cleaned byte by byte like PHP's non-unicode preg_replace + substr.
 *
 * A site's traffic for a minute or an hour, counted by the daemon from the
 * proxy's access logs. Minutes come in on the telemetry envelope, are kept
 * for two days and are rolled into hours, which are kept for 90 days.
 *
 * `site` is the app's site-file stem: its name with anything outside
 * [A-Za-z0-9_-] turned into "-". `visitors` are the visitors first seen that
 * UTC day in the bucket, so a day's buckets add up to its unique visitors.
 */
import { transaction } from '@/server/db';
import { Model } from '@/server/orm/Model';
import { sql } from 'kysely';
import { now } from '@/server/laravel/clock';
import type { Machine } from './Machine';

/** PHP round(): half away from zero, after pre-rounding to 15 significant digits. */
function phpRound(value: number, precision = 0): number {
    const f = 10 ** precision;
    const scaled = Number((value * f).toPrecision(15));
    return (Math.sign(scaled) * Math.round(Math.abs(scaled))) / f;
}

type Pair = [string, number];

export interface TrafficTotals {
    requests: number;
    status_2xx: number;
    status_3xx: number;
    status_4xx: number;
    status_5xx: number;
    bytes: number;
    visitors: number;
    p50_ms: number | null;
    p95_ms: number | null;
    paths: Pair[];
    referrers: Pair[];
}

/** PHP preg_replace without /u then substr(0, 120): every byte outside `allowed` becomes '-'. */
function cleanKey(value: string, allowed: RegExp): string {
    let out = '';
    for (const byte of Buffer.from(value, 'utf8')) {
        const ch = String.fromCharCode(byte);
        out += byte < 0x80 && allowed.test(ch) ? ch : '-';
        if (out.length >= 120) break;
    }
    return out.slice(0, 120);
}

/** mb_strcut($s, 0, $bytes): at most `bytes` UTF-8 bytes, never splitting a character. */
function mbStrcut(value: string, bytes: number): string {
    const buf = Buffer.from(value, 'utf8');
    if (buf.length <= bytes) return value;
    let end = bytes;
    while (end > 0 && (buf[end] & 0xc0) === 0x80) end--;
    return buf.subarray(0, end).toString('utf8');
}

const isPhpArray = (v: unknown): v is Record<string | number, unknown> => v !== null && typeof v === 'object';
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);
const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
/** PHP is_numeric(). */
const isNumeric = (v: unknown): boolean => isNumber(v) || (typeof v === 'string' && /^\s*[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?\s*$/.test(v));
/** PHP (int) on a database value. */
const phpInt = (v: unknown): number => {
    if (typeof v === 'number') return Math.trunc(v);
    const m = /^\s*[+-]?\d+/.exec(String(v ?? ''));
    return m ? Number(m[0]) : 0;
};
const chunks = <T>(list: T[], size: number): T[][] => {
    const out: T[][] = [];
    for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
    return out;
};

export interface TrafficRollupAttributes {
    id: number;
    machine_id: number;
    site: string;
    /** unix time the bucket starts at */
    bucket: number;
    /** 60 or 3600 */
    seconds: number;
    requests: number;
    status_2xx: number;
    status_3xx: number;
    status_4xx: number;
    status_5xx: number;
    bytes: number;
    p50_ms: number | null;
    p95_ms: number | null;
    visitors: number;
    /** JSON [name, count] pairs */
    paths: string | null;
    /** JSON [host, count] pairs */
    referrers: string | null;
    rolled: boolean;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface TrafficRollup extends TrafficRollupAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class TrafficRollup extends Model {
    static override table = 'traffic_rollups';
    static override phpClass = 'App\\Models\\TrafficRollup';
    static override timestamps = false;
    static override guarded = [];
    static override casts = {
        rolled: 'boolean',
    } as const;

    static readonly MINUTE = 60;
    static readonly HOUR = 3600;
    /** The most rollups one request may carry. */
    static readonly MAX_PER_REQUEST = 2000;
    /** Minutes are kept this long, then only their hours are. */
    static readonly KEEP_MINUTES_SECONDS = 172800;
    /** Minutes older than this are turned away, so they're rolled up before they're pruned. */
    static readonly ACCEPT_SECONDS = 169200;
    static readonly KEEP_HOURS_DAYS = 90;
    /** The top paths and referrers an hour keeps. */
    static readonly TOP_KEPT = 20;
    private static readonly MAX_COUNT = 1_000_000_000_000;
    private static readonly MAX_MS = 3_600_000;
    private static readonly COUNTERS = ['requests', 'status_2xx', 'status_3xx', 'status_4xx', 'status_5xx', 'bytes', 'visitors'] as const;

    /** The site-file stem of an app: what the daemon calls its site. */
    static siteOf(app: string): string {
        return cleanKey(app, /[A-Za-z0-9_-]/);
    }

    /**
     * A site key as the daemon sends it: an app's stem, or a site of the
     * machine's own web server, whose key has a dot (ExistingSites).
     */
    static keyOf(site: string): string {
        return cleanKey(site, /[A-Za-z0-9_.-]/);
    }

    /**
     * Stores a batch of per-minute rollups from the daemon, in one upsert. A
     * minute sent again replaces the one kept. Returns how many were kept.
     */
    static async ingest(machine: Machine, rollups: unknown): Promise<number> {
        const nowTs = now().getTimestamp();
        const rows = new Map<string, Record<string, unknown>>();
        const list = Array.isArray(rollups) ? rollups : isPhpArray(rollups) ? Object.values(rollups) : [];
        for (const rollup of list.slice(0, TrafficRollup.MAX_PER_REQUEST)) {
            if (!isPhpArray(rollup) || typeof rollup.site !== 'string' || !isInt(rollup.minute)) continue;
            const site = TrafficRollup.keyOf(rollup.site);
            const minute = rollup.minute;
            if (site === '' || minute % 60 !== 0 || minute > nowTs + 120 || minute < nowTs - TrafficRollup.ACCEPT_SECONDS) continue;

            const row: Record<string, unknown> = { machine_id: machine.id, site, bucket: minute, seconds: TrafficRollup.MINUTE };
            for (const counter of TrafficRollup.COUNTERS) row[counter] = TrafficRollup.clampCount(rollup[counter] ?? null);
            row.p50_ms = TrafficRollup.ms(rollup.p50_ms ?? null);
            row.p95_ms = TrafficRollup.ms(rollup.p95_ms ?? null);
            row.paths = TrafficRollup.encode(TrafficRollup.top(rollup.paths ?? null, 500));
            row.referrers = TrafficRollup.encode(TrafficRollup.top(rollup.referrers ?? null, 253));
            row.rolled = false;
            // Sent twice in one batch: the last one counts.
            rows.set(`${site}|${minute}`, row);
        }

        const update = [...TrafficRollup.COUNTERS, 'p50_ms', 'p95_ms', 'paths', 'referrers', 'rolled'];
        for (const chunk of chunks([...rows.values()], 500)) {
            await TrafficRollup.query().upsert(chunk, ['machine_id', 'site', 'seconds', 'bucket'], update);
        }

        return rows.size;
    }

    /**
     * Counts minutes that came in since the last run into their hours. An
     * hour is worked out again from all its minutes, so it's right however
     * late or often they came. Returns how many hours were written.
     */
    static async rollUp(): Promise<number> {
        let written = 0;
        const hourRows = await TrafficRollup.query()
            .where('rolled', false)
            .where('seconds', TrafficRollup.MINUTE)
            .select(sql`bucket - (bucket % 3600) as hour`)
            .distinct()
            .get();
        const hours = hourRows.map((row) => phpInt(row.getAttribute('hour'))).sort((a, b) => a - b);
        const update = [...TrafficRollup.COUNTERS, 'p50_ms', 'p95_ms', 'paths', 'referrers', 'rolled'];

        for (const hour of hours) {
            written += await transaction(async () => {
                const inHour = () => TrafficRollup.query().where('seconds', TrafficRollup.MINUTE).where('bucket', '>=', hour).where('bucket', '<', hour + 3600);
                const pending = await inHour().where('rolled', false).select('id', 'machine_id', 'site').get();
                if (pending.length === 0) return 0;

                // Flag the minutes before reading them: one sent again after this is
                // back to rolled = false, so the next run counts it.
                for (const chunk of chunks(pending.map((row) => row.id), 1000)) {
                    await TrafficRollup.query().whereIn('id', chunk).update({ rolled: true });
                }
                const keys = new Set(pending.map((row) => `${row.machine_id}|${row.site}`));

                // One machine at a time, so a big fleet's hour is never all in memory.
                const rows: Record<string, unknown>[] = [];
                for (const machineId of new Set(pending.map((row) => row.machine_id))) {
                    const minutes = await inHour()
                        .where('machine_id', machineId)
                        .select('id', 'machine_id', 'site', ...TrafficRollup.COUNTERS, 'p50_ms', 'p95_ms', 'paths', 'referrers', 'rolled')
                        .get();
                    const groups = new Map<string, TrafficRollup[]>();
                    for (const row of minutes) {
                        const key = `${row.machine_id}|${row.site}`;
                        if (!keys.has(key)) continue;
                        if (!groups.has(key)) groups.set(key, []);
                        groups.get(key)!.push(row);
                    }
                    for (const group of groups.values()) {
                        const first = group[0];
                        const hourly = TrafficRollup.combine(group, TrafficRollup.TOP_KEPT);
                        rows.push({
                            machine_id: first.machine_id,
                            site: first.site,
                            bucket: hour,
                            seconds: TrafficRollup.HOUR,
                            ...hourly,
                            paths: TrafficRollup.encode(hourly.paths),
                            referrers: TrafficRollup.encode(hourly.referrers),
                            rolled: true,
                        });
                    }
                }

                for (const chunk of chunks(rows, 500)) {
                    await TrafficRollup.query().upsert(chunk, ['machine_id', 'site', 'seconds', 'bucket'], update);
                }

                return rows.length;
            });
        }

        return written;
    }

    /** Deletes minutes past two days and hours past 90 days. */
    static async prune(): Promise<number> {
        const nowTs = now().getTimestamp();
        return (
            (await TrafficRollup.query().where('seconds', TrafficRollup.MINUTE).where('bucket', '<', nowTs - TrafficRollup.KEEP_MINUTES_SECONDS).delete()) +
            (await TrafficRollup.query().where('seconds', TrafficRollup.HOUR).where('bucket', '<', nowTs - TrafficRollup.KEEP_HOURS_DAYS * 86400).delete())
        );
    }

    /**
     * Rows added together: counters summed, response times weighted by
     * requests, and the top lists merged.
     */
    static combine(rows: Iterable<TrafficRollup>, keep: number): TrafficTotals {
        const sums: Record<string, number> = { requests: 0, status_2xx: 0, status_3xx: 0, status_4xx: 0, status_5xx: 0, bytes: 0, visitors: 0 };
        const weighted: Record<'p50_ms' | 'p95_ms', [number, number]> = { p50_ms: [0, 0], p95_ms: [0, 0] };
        const lists: Record<'paths' | 'referrers', Map<string, number>> = { paths: new Map(), referrers: new Map() };

        for (const row of rows) {
            for (const counter of Object.keys(sums)) sums[counter] += phpInt(row.getAttribute(counter));
            for (const key of ['p50_ms', 'p95_ms'] as const) {
                const value = row.getAttribute(key);
                if (value !== null && value !== undefined) {
                    const weight = Math.max(1, phpInt(row.requests));
                    weighted[key][0] += Number(value) * weight;
                    weighted[key][1] += weight;
                }
            }
            for (const key of ['paths', 'referrers'] as const) {
                for (const [name, count] of TrafficRollup.decode(row.getAttribute(key))) {
                    lists[key].set(name, (lists[key].get(name) ?? 0) + count);
                }
            }
        }

        // arsort keeps ties in insertion order, like a stable sort.
        const top = (counts: Map<string, number>): Pair[] => [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, keep);

        return {
            requests: sums.requests,
            status_2xx: sums.status_2xx,
            status_3xx: sums.status_3xx,
            status_4xx: sums.status_4xx,
            status_5xx: sums.status_5xx,
            bytes: sums.bytes,
            visitors: sums.visitors,
            p50_ms: weighted.p50_ms[1] > 0 ? phpRound(weighted.p50_ms[0] / weighted.p50_ms[1], 2) : null,
            p95_ms: weighted.p95_ms[1] > 0 ? phpRound(weighted.p95_ms[0] / weighted.p95_ms[1], 2) : null,
            paths: top(lists.paths),
            referrers: top(lists.referrers),
        };
    }

    static decode(json: unknown): Pair[] {
        let pairs: unknown = null;
        if (typeof json === 'string') {
            try {
                pairs = JSON.parse(json);
            } catch {
                pairs = null;
            }
        }
        if (!isPhpArray(pairs)) return [];

        const out: Pair[] = [];
        for (const pair of Object.values(pairs)) {
            if (isPhpArray(pair) && typeof pair[0] === 'string' && isInt(pair[1])) out.push([pair[0], pair[1]]);
        }
        return out;
    }

    /** PHP private count() (renamed: Model has a static count()). */
    private static clampCount(value: unknown): number {
        return isNumber(value) ? Math.trunc(Math.max(0, Math.min(TrafficRollup.MAX_COUNT, value))) : 0;
    }

    private static ms(value: unknown): number | null {
        return isNumber(value) ? phpRound(Math.max(0, Math.min(TrafficRollup.MAX_MS, value)), 2) : null;
    }

    /** The first 20 [name, count] pairs that make sense, names cut to a length. */
    private static top(pairs: unknown, length: number): Pair[] {
        if (!isPhpArray(pairs)) return [];

        const out: Pair[] = [];
        for (const pair of Object.values(pairs).slice(0, TrafficRollup.TOP_KEPT)) {
            if (!isPhpArray(pair) || typeof pair[0] !== 'string' || pair[0] === '' || !isNumeric(pair[1])) continue;
            const count = TrafficRollup.clampCount(Number(String(pair[1]).trim()));
            if (count > 0) out.push([mbStrcut(pair[0], length), count]);
        }
        return out;
    }

    private static encode(pairs: Pair[]): string | null {
        return pairs.length === 0 ? null : JSON.stringify(pairs);
    }
}
