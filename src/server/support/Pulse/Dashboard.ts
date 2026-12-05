/**
 * What the cards of resources/views/vendor/pulse/dashboard.blade.php show (the Livewire cards
 * Laravel\Pulse\Livewire\*), as props for the admin/Pulse page:
 *
 *   servers, usage, queues, cache, slow queries, exceptions, slow requests, slow jobs and
 *   slow outgoing requests, over the period in `?period=` (1_hour, 6_hours, 24_hours, 7_days).
 *
 * The cards' own query parameters work as in PHP: `usage`, `exceptions`, `slow-queries`,
 * `slow-requests`, `slow-jobs`, `slow-outgoing-requests` (the sort order).
 */
import crypto from 'node:crypto';
import { Carbon } from '@/server/laravel/carbon';
import { config } from '@/server/laravel/config';
import { nowMs } from '@/server/laravel/clock';
import { User } from '@/server/models/User';
import { hours, type Interval } from './DatabaseStorage';
import { Pulse } from './Pulse';
import { RECORDERS, threshold } from './recorders';

export type Period = string;

/** Concerns\HasPeriod::periodAsInterval. */
export function periodAsInterval(period: Period | null): Interval {
    return hours(new Map([['6_hours', 6], ['24_hours', 24], ['7_days', 168]]).get(period ?? '') ?? 1);
}

/** Concerns\HasPeriod::periodForHumans. */
export function periodForHumans(period: Period | null): string {
    return new Map([['6_hours', '6 hours'], ['24_hours', '24 hours'], ['7_days', '7 days']]).get(period ?? '') ?? 'hour';
}

function recorder(name: string): Record<string, unknown> {
    const all = config<Record<string, unknown>>('pulse.recorders', {}) ?? {};
    return (all[RECORDERS + name] as Record<string, unknown> | undefined) ?? {};
}

/** The card's sample rate and its single threshold (null when thresholds are per pattern). */
function cardConfig(name: string): { sampleRate: number; threshold: number | null } {
    const cfg = recorder(name);
    const t = cfg.threshold;
    return {
        sampleRate: Number(cfg.sample_rate ?? 1),
        threshold: t === undefined || t === null ? null : typeof t === 'object' ? null : Number(t),
    };
}

function decodeKey(key: string | null): unknown[] {
    try {
        const value = JSON.parse(key ?? 'null');
        return Array.isArray(value) ? value : [];
    } catch {
        return [];
    }
}

const intOf = (value: unknown) => Math.trunc(Number(value ?? 0)) || 0;

// ---------------------------------------------------------------- cards

export interface ServerCard {
    slug: string;
    name: string;
    cpu_current: number;
    cpu: Record<string, number | null>;
    memory_current: number;
    memory_total: number;
    memory: Record<string, number | null>;
    storage: { directory: string; total: number; used: number }[];
    updated_at: number;
    updated_ago: string;
    recently_reported: boolean;
}

/** Livewire\Servers: the servers pulse:check reports, by name. */
export async function serversCard(period: Period | null): Promise<ServerCard[]> {
    const interval = periodAsInterval(period);
    const graphs = await Pulse.graph(['cpu', 'memory'], 'avg', interval);
    const systems = await Pulse.values('system');
    const out: ServerCard[] = [];
    for (const [slug, system] of systems) {
        let values: Record<string, unknown> = {};
        try {
            values = JSON.parse(system.value) as Record<string, unknown>;
        } catch {
            continue;
        }
        const updatedAt = system.timestamp;
        out.push({
            slug,
            name: String(values.name ?? ''),
            cpu_current: intOf(values.cpu),
            cpu: graphs[slug]?.cpu ?? {},
            memory_current: intOf(values.memory_used),
            memory_total: intOf(values.memory_total),
            memory: graphs[slug]?.memory ?? {},
            storage: Array.isArray(values.storage)
                ? (values.storage as Record<string, unknown>[]).map((s) => ({ directory: String(s.directory ?? ''), total: intOf(s.total), used: intOf(s.used) }))
                : [],
            updated_at: updatedAt,
            updated_ago: new Carbon(updatedAt * 1000).diffForHumans(),
            recently_reported: updatedAt * 1000 > nowMs() - 30_000,
        });
    }
    return out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

export type UsageType = 'requests' | 'slow_requests' | 'jobs';

export interface UsageCard {
    usage: UsageType;
    users: { key: string; user: { name: string; extra: string; avatar: string }; count: number }[];
    sampleRate: number;
    threshold: number | null;
}

/** Laravel\Pulse\Users::find: name, email and avatar (a Gravatar when there is no picture). */
async function resolveUsers(keys: string[]): Promise<(key: string) => { name: string; extra: string; avatar: string }> {
    const ids = keys.filter((k) => /^\d+$/.test(k)).map(Number);
    const users = ids.length > 0 ? await User.findMany(ids) : [];
    return (key) => {
        const user = users.find((u) => String(u.id) === String(key)) as (User & { avatar?: string | null }) | undefined;
        const email = user?.email ?? null;
        return {
            name: user?.name ?? `ID: ${key}`,
            extra: email ?? '',
            avatar:
                user?.avatar ??
                (email ? `https://gravatar.com/avatar/${crypto.createHash('sha256').update(email.toLowerCase().trim()).digest('hex')}?d=mp` : 'https://gravatar.com/avatar?d=mp'),
        };
    };
}

/** Livewire\Usage: the 10 users making the most requests, slow requests or queued jobs. */
export async function usageCard(period: Period | null, usage: string | null): Promise<UsageCard> {
    const type: UsageType = usage === 'slow_requests' || usage === 'jobs' ? usage : 'requests';
    const counts = await Pulse.aggregate({ requests: 'user_request', slow_requests: 'slow_user_request', jobs: 'user_job' }[type], 'count', periodAsInterval(period), null, 'desc', 10);
    const find = await resolveUsers(counts.map((row) => String(row.key)));
    const cfg = cardConfig({ requests: 'UserRequests', slow_requests: 'SlowRequests', jobs: 'UserJobs' }[type]);
    return {
        usage: type,
        users: counts.map((row) => ({ key: String(row.key), user: find(String(row.key)), count: intOf(row.count) })),
        sampleRate: cfg.sampleRate,
        threshold: type === 'slow_requests' ? cardConfig('SlowRequests').threshold : null,
    };
}

export interface QueuesCard {
    queues: Record<string, Record<string, Record<string, number | null>>>;
    showConnection: boolean;
    sampleRate: number;
}

/** Livewire\Queues: queued, processing, processed, released and failed per queue. */
export async function queuesCard(period: Period | null): Promise<QueuesCard> {
    const queues = await Pulse.graph(['queued', 'processing', 'processed', 'released', 'failed'], 'count', periodAsInterval(period));
    const connections = new Set(Object.keys(queues).map((q) => q.split(':')[0]));
    return { queues, showConnection: connections.size > 1, sampleRate: cardConfig('Queues').sampleRate };
}

export interface CacheCard {
    all: { hits: number; misses: number };
    keys: { key: string; hits: number; misses: number }[];
    sampleRate: number;
}

/** Livewire\Cache: hits and misses overall and per key. */
export async function cacheCard(period: Period | null): Promise<CacheCard> {
    const interval = periodAsInterval(period);
    const totals = (await Pulse.aggregateTotal(['cache_hit', 'cache_miss'], 'count', interval)) as Record<string, number | null>;
    const keys = await Pulse.aggregateTypes(['cache_hit', 'cache_miss'], 'count', interval);
    return {
        all: { hits: intOf(totals.cache_hit), misses: intOf(totals.cache_miss) },
        keys: keys.map((row) => ({ key: String(row.key ?? ''), hits: intOf(row.cache_hit), misses: intOf(row.cache_miss) })),
        sampleRate: cardConfig('CacheInteractions').sampleRate,
    };
}

export interface ListCard<Row> {
    orderBy: string;
    rows: Row[];
    sampleRate: number;
    threshold: number | null;
}

/** Livewire\SlowQueries. */
export async function slowQueriesCard(period: Period | null, orderBy: string | null): Promise<ListCard<{ sql: string; location: string | null; slowest: number; count: number; threshold: number }>> {
    const order = orderBy === 'count' ? 'count' : 'slowest';
    const rows = await Pulse.aggregate('slow_query', ['max', 'count'], periodAsInterval(period), order === 'count' ? 'count' : 'max');
    return {
        orderBy: order,
        rows: rows.map((row) => {
            const [sql, location] = decodeKey(row.key);
            return { sql: String(sql ?? ''), location: (location as string | null) ?? null, slowest: intOf(row.max), count: intOf(row.count), threshold: threshold('SlowQueries', String(sql ?? '')) };
        }),
        ...cardConfig('SlowQueries'),
    };
}

/** Livewire\Exceptions. */
export async function exceptionsCard(period: Period | null, orderBy: string | null): Promise<ListCard<{ class: string; location: string | null; latest: number; latest_ago: string; count: number }>> {
    const order = orderBy === 'latest' ? 'latest' : 'count';
    const rows = await Pulse.aggregate('exception', ['max', 'count'], periodAsInterval(period), order === 'latest' ? 'max' : 'count');
    return {
        orderBy: order,
        rows: rows.map((row) => {
            const [cls, location] = decodeKey(row.key);
            const latest = intOf(row.max);
            return {
                class: String(cls ?? ''),
                location: (location as string | null) ?? null,
                latest,
                latest_ago: new Carbon(latest * 1000).diffForHumans({ syntax: Carbon.DIFF_ABSOLUTE, short: true }),
                count: intOf(row.count),
            };
        }),
        sampleRate: cardConfig('Exceptions').sampleRate,
        threshold: null,
    };
}

/** Livewire\SlowRequests. */
export async function slowRequestsCard(period: Period | null, orderBy: string | null): Promise<ListCard<{ method: string; uri: string; action: string; count: number; slowest: number; threshold: number }>> {
    const order = orderBy === 'count' ? 'count' : 'slowest';
    const rows = await Pulse.aggregate('slow_request', ['max', 'count'], periodAsInterval(period), order === 'count' ? 'count' : 'max');
    return {
        orderBy: order,
        rows: rows.map((row) => {
            const [method, uri, action] = decodeKey(row.key);
            return { method: String(method ?? ''), uri: String(uri ?? ''), action: String(action ?? ''), count: intOf(row.count), slowest: intOf(row.max), threshold: threshold('SlowRequests', String(uri ?? '')) };
        }),
        ...cardConfig('SlowRequests'),
    };
}

/** Livewire\SlowJobs. */
export async function slowJobsCard(period: Period | null, orderBy: string | null): Promise<ListCard<{ job: string; slowest: number; count: number; threshold: number }>> {
    const order = orderBy === 'count' ? 'count' : 'slowest';
    const rows = await Pulse.aggregate('slow_job', ['max', 'count'], periodAsInterval(period), order === 'count' ? 'count' : 'max');
    return {
        orderBy: order,
        rows: rows.map((row) => ({ job: String(row.key ?? ''), slowest: intOf(row.max), count: intOf(row.count), threshold: threshold('SlowJobs', String(row.key ?? '')) })),
        ...cardConfig('SlowJobs'),
    };
}

/** Livewire\SlowOutgoingRequests. */
export async function slowOutgoingRequestsCard(period: Period | null, orderBy: string | null): Promise<ListCard<{ method: string; uri: string; slowest: number; count: number; threshold: number }>> {
    const order = orderBy === 'count' ? 'count' : 'slowest';
    const rows = await Pulse.aggregate('slow_outgoing_request', ['max', 'count'], periodAsInterval(period), order === 'count' ? 'count' : 'max');
    return {
        orderBy: order,
        rows: rows.map((row) => {
            const [method, uri] = decodeKey(row.key);
            return { method: String(method ?? ''), uri: String(uri ?? ''), slowest: intOf(row.max), count: intOf(row.count), threshold: threshold('SlowOutgoingRequests', String(uri ?? '')) };
        }),
        ...cardConfig('SlowOutgoingRequests'),
    };
}

/**
 * The page's props. Each card is a lazy prop, so the page's 5 second poll and a card's own
 * sort reload only what they show.
 */
export function dashboardProps(query: (name: string) => string | null): Record<string, unknown> {
    const period = query('period') ?? '1_hour';
    return {
        period,
        periodForHumans: periodForHumans(period),
        servers: () => serversCard(period),
        usage: () => usageCard(period, query('usage')),
        queues: () => queuesCard(period),
        cache: () => cacheCard(period),
        slowQueries: () => slowQueriesCard(period, query('slow-queries')),
        exceptions: () => exceptionsCard(period, query('exceptions')),
        slowRequests: () => slowRequestsCard(period, query('slow-requests')),
        slowJobs: () => slowJobsCard(period, query('slow-jobs')),
        slowOutgoingRequests: () => slowOutgoingRequestsCard(period, query('slow-outgoing-requests')),
    };
}
