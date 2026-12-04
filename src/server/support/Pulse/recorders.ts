/**
 * Laravel\Pulse\Recorders\*: what config/pulse.php turns on, writing the same types and keys
 * as PHP (`slow_request` with `["GET","\/path","Controller@method"]`, `user_request` with the
 * user id, `exception` with `[class, location]`, ...). boot.ts connects them to the request
 * kernel, the queue, the cache, the HTTP client, the database and pulse:check.
 *
 * Locations (exceptions, slow queries) name the TypeScript file and line, relative to the base
 * path, where PHP names the PHP file.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import { execSync } from 'node:child_process';
import { Cache } from '@/server/laravel/cache';
import { config } from '@/server/laravel/config';
import { nowMs } from '@/server/laravel/clock';
import { basePath } from '@/server/laravel/paths';
import { Str } from '@/server/laravel/str';
import { pcre } from '@/server/laravel/validation';
import { phpJsonEncode } from '@/server/httpClient/php';
import { domainHost } from '@/server/http/router';
import { Edition } from '@/server/support/Edition';
import { Pulse, type SharedBeat } from './Pulse';

export const RECORDERS = 'Laravel\\Pulse\\Recorders\\';

type Cfg = Record<string, unknown>;

/** config('pulse.recorders.<class>'), or false when the recorder is switched off. */
export function recorderConfig(name: string): Cfg | false {
    const all = config<Record<string, unknown>>('pulse.recorders', {}) ?? {};
    const cfg = all[RECORDERS + name];
    if (cfg === false || cfg === undefined) return false;
    if (typeof cfg === 'object' && cfg !== null && 'enabled' in cfg && !truthy((cfg as Cfg).enabled)) return false;
    return (cfg ?? {}) as Cfg;
}

function truthy(value: unknown): boolean {
    if (typeof value === 'string') return !['', '0', 'false', 'off', 'no', '(false)'].includes(value.toLowerCase());
    return Boolean(value);
}

function setting<T>(name: string, key: string, fallback: T): T {
    const all = config<Record<string, unknown>>('pulse.recorders', {}) ?? {};
    const cfg = all[RECORDERS + name] as Cfg | undefined;
    const value = cfg?.[key];
    return (value === undefined || value === null ? fallback : value) as T;
}

/** Concerns\Sampling::shouldSample (Lottery::odds($rate)). */
export function shouldSample(name: string): boolean {
    const rate = Number(setting(name, 'sample_rate', 1));
    return rate >= 1 || Math.random() <= rate;
}

/** Concerns\Sampling::shouldSampleDeterministically: the same seed is always in or out. */
export function shouldSampleDeterministically(name: string, seed: string): boolean {
    const hash = md5(seed);
    const value = parseInt(hash, 16) / Math.pow(16, 32);
    return value <= Number(setting(name, 'sample_rate', 1));
}

/** Concerns\Ignores::shouldIgnore. */
export function shouldIgnore(name: string, value: string): boolean {
    const patterns = setting<string[]>(name, 'ignore', []);
    return (Array.isArray(patterns) ? patterns : Object.values(patterns)).some((pattern) => {
        const re = pcre(String(pattern));
        re.lastIndex = 0;
        return re.test(value);
    });
}

/** Concerns\Thresholds::threshold: one number, or patterns with a `default`. */
export function threshold(name: string, key: string): number {
    const cfg = setting<unknown>(name, 'threshold', 1000);
    if (typeof cfg !== 'object' || cfg === null) return Number(cfg);
    const entries = Object.entries(cfg as Record<string, unknown>).filter(([pattern]) => pattern !== 'default');
    for (const [pattern, value] of entries) {
        const re = pcre(pattern);
        re.lastIndex = 0;
        if (re.test(key)) return Number(value);
    }
    return Number((cfg as Record<string, unknown>).default ?? 1000);
}

export function underThreshold(name: string, duration: number, key: string): boolean {
    return duration < threshold(name, key);
}

/** Concerns\Groups::group: the first pattern that matches rewrites the value. */
export function group(name: string, value: string): string {
    const groups = setting<Record<string, string> | string[]>(name, 'groups', {});
    if (Array.isArray(groups)) return value;
    for (const [pattern, replacement] of Object.entries(groups)) {
        const re = pcre(pattern);
        const global = new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g');
        if (!global.test(value)) continue;
        global.lastIndex = 0;
        return value.replace(global, String(replacement).replace(/\\(\d)/g, '$$$1'));
    }
    return value;
}

function md5(value: string): string {
    return crypto.createHash('md5').update(value, 'utf8').digest('hex');
}

// ---------------------------------------------------------------- locations

const PULSE_DIR = '/src/server/support/Pulse/';

function frames(stack: string | undefined): { file: string; line: number | null }[] {
    const out: { file: string; line: number | null }[] = [];
    for (const raw of (stack ?? '').split('\n').slice(1)) {
        const m = /\(?((?:file:\/\/)?[^\s()]+?):(\d+):\d+\)?\s*$/.exec(raw.trim());
        if (!m) continue;
        out.push({ file: m[1].replace(/^file:\/\//, ''), line: Number(m[2]) });
    }
    return out;
}

function formatLocation(file: string, line: number | null): string {
    const base = basePath() + '/';
    return (file.startsWith(base) ? file.slice(base.length) : file) + (line === null ? '' : `:${line}`);
}

function isVendorFile(file: string): boolean {
    return file.startsWith('node:') || file.includes('/node_modules/') || file.includes(PULSE_DIR) || !file.includes('/');
}

/** The first frame in the app's code (exceptions: the throwing frame when it is the app's). */
export function exceptionLocation(e: unknown): string {
    const list = frames(e instanceof Error ? e.stack : undefined);
    if (list.length === 0) return 'unknown';
    const first = list[0];
    const firstNonVendor = list.find((f) => !isVendorFile(f.file));
    if (!isVendorFile(first.file) || firstNonVendor === undefined) return formatLocation(first.file, first.line);
    return formatLocation(firstNonVendor.file, firstNonVendor.line);
}

/** SlowQueries::resolveLocation: the first frame outside the database layer and Pulse. */
export function queryLocation(stack: string | undefined): string {
    const frame = frames(stack).find((f) => !isVendorFile(f.file) && !/\/src\/server\/(db|orm)\//.test(f.file));
    return frame === undefined ? '' : formatLocation(frame.file, frame.line);
}

/** The PHP class of an exception (`phpClass` on ported exceptions), else its JS name. */
export function exceptionClass(e: unknown): string {
    if (e === null || typeof e !== 'object') return 'Error';
    const ctor = (e as { constructor?: { phpClass?: unknown; name?: string } }).constructor;
    if (typeof ctor?.phpClass === 'string' && ctor.phpClass !== '') return ctor.phpClass;
    return ctor?.name || 'Error';
}

// ---------------------------------------------------------------- request recorders

export interface RecordedRequest {
    method: string;
    route?: { def: { uri: string; action: string; domain: Record<string, string | null> } } | null;
}

/** Concerns\LivewireRoutes::resolveRoutePath: [domain + '/uri', action name]. */
export function resolveRoutePath(req: RecordedRequest): [string, string] {
    const def = req.route!.def;
    const domain = domainHost((def.domain[Edition.current()] ?? null) as never) ?? '';
    const path = domain + (def.uri.startsWith('/') ? def.uri : `/${def.uri}`);
    const via = def.action === 'Closure' ? 'Closure' : def.action.includes('@') ? def.action : `${def.action}@__invoke`;
    return [path, via];
}

/** Recorders\SlowRequests. */
export function recordSlowRequest(startedAtMs: number, req: RecordedRequest, userId: string | number | null): void {
    if (!req.route || !shouldSample('SlowRequests')) return;
    const [path, via] = resolveRoutePath(req);
    const duration = Math.trunc(nowMs() - startedAtMs);
    if (shouldIgnore('SlowRequests', path) || underThreshold('SlowRequests', duration, path)) return;
    const timestamp = Math.floor(startedAtMs / 1000);
    Pulse.record('slow_request', phpJsonEncode([req.method, path, via]), duration, timestamp).max().count();
    if (userId !== null && userId !== undefined && userId !== '' && userId !== 0) {
        Pulse.record('slow_user_request', String(userId), null, timestamp).count();
    }
}

/** Recorders\UserRequests. */
export function recordUserRequest(startedAtMs: number, req: RecordedRequest, userId: string | number | null): void {
    if (userId === null || userId === undefined || !req.route || !shouldSample('UserRequests')) return;
    if (shouldIgnore('UserRequests', resolveRoutePath(req)[0])) return;
    Pulse.record('user_request', String(userId), null, Math.floor(startedAtMs / 1000)).count();
}

// ---------------------------------------------------------------- exceptions

const recordedExceptions = new WeakSet<object>();

/** Recorders\Exceptions (each reported exception once). */
export function recordException(e: unknown): void {
    if (e !== null && typeof e === 'object') {
        if (recordedExceptions.has(e)) return;
        recordedExceptions.add(e);
    }
    const timestamp = Math.floor(nowMs() / 1000);
    Pulse.lazy(() => {
        const cls = exceptionClass(e);
        if (!shouldSample('Exceptions') || shouldIgnore('Exceptions', cls)) return;
        const location = truthy(setting('Exceptions', 'location', true)) ? exceptionLocation(e) : null;
        Pulse.record('exception', phpJsonEncode([cls, location]), timestamp, timestamp).max().count();
    });
}

// ---------------------------------------------------------------- queues

export type QueueEventType = 'queued' | 'processing' | 'processed' | 'released' | 'failed';

export interface QueueHandleLike {
    connectionName: string;
    getConnectionName(): string;
    getQueue(): string;
    uuid(): string | null;
    resolveName(): string;
}

function normalizeSqsQueue(connection: string, queue: string): string {
    const cfg = config<Cfg | null>(`queue.connections.${connection}`, null) ?? {};
    if (cfg.driver !== 'sqs') return queue;
    let out = queue;
    if (cfg.prefix) out = out.replace(new RegExp('^' + String(cfg.prefix).replace(/[.*+?^${}()|[\]\\#]/g, '\\$&') + '/'), '');
    if (cfg.suffix) out = out.replace(new RegExp(String(cfg.suffix).replace(/[.*+?^${}()|[\]\\#]/g, '\\$&') + '$'), '');
    return out;
}

/** Recorders\Queues for a job being worked (processing, processed, released, failed). */
export function recordQueueHandle(type: Exclude<QueueEventType, 'queued'>, job: QueueHandleLike): void {
    if (job.connectionName === 'sync') return;
    const timestamp = Math.floor(nowMs() / 1000);
    const connection = job.getConnectionName();
    const queue = job.getQueue();
    const uuid = job.uuid() ?? '';
    const name = job.resolveName();
    Pulse.lazy(() => recordQueue(type, connection, queue, uuid, name, timestamp));
}

/** Recorders\Queues for JobQueued. */
export function recordQueued(connectionName: string, job: { queue?: string | null }, payload: { uuid: string; displayName: string }): void {
    if (connectionName === 'sync') return;
    const timestamp = Math.floor(nowMs() / 1000);
    const queue = job.queue ?? null;
    Pulse.lazy(() => recordQueue('queued', connectionName, queue, payload.uuid, payload.displayName, timestamp));
}

function recordQueue(type: QueueEventType, connection: string, queue: string | null, uuid: string, name: string, timestamp: number): void {
    if (!shouldSampleDeterministically('Queues', uuid) || shouldIgnore('Queues', name)) return;
    const resolved = queue === null ? String(config(`queue.connections.${connection}.queue`, 'default') ?? 'default') : normalizeSqsQueue(connection, queue);
    Pulse.record(type, `${connection}:${resolved}`, null, timestamp).count().onlyBuckets();
}

/** Recorders\SlowJobs: the time from JobProcessing to processed, released or failed. */
export class SlowJobsRecorder {
    protected lastJobStartedProcessingAt: number | null = null;

    record(type: 'processing' | 'processed' | 'released' | 'failed', job: QueueHandleLike): void {
        if (job.connectionName === 'sync') return;
        const now = nowMs();
        if (type === 'processing') {
            this.lastJobStartedProcessingAt = now;
            return;
        }
        if (this.lastJobStartedProcessingAt === null) return;
        const started = this.lastJobStartedProcessingAt;
        this.lastJobStartedProcessingAt = null;
        const name = job.resolveName();
        const timestamp = Math.floor(now / 1000);
        Pulse.lazy(() => {
            const duration = now - started;
            if (!shouldSample('SlowJobs') || shouldIgnore('SlowJobs', name) || underThreshold('SlowJobs', duration, name)) return;
            Pulse.record('slow_job', name, duration, timestamp).max().count();
        });
    }
}

/** Recorders\UserJobs: who dispatched queued jobs (the user signed in when it was queued). */
export function recordUserJob(connectionName: string, payload: { displayName: string }): void {
    if (connectionName === 'sync') return;
    const timestamp = Math.floor(nowMs() / 1000);
    const name = payload.displayName;
    const userId = Pulse.resolveAuthenticatedUserId();
    Pulse.lazy(() => {
        if (userId === null || !shouldSample('UserJobs') || shouldIgnore('UserJobs', name)) return;
        Pulse.record('user_job', String(userId), null, timestamp).count();
    });
}

// ---------------------------------------------------------------- cache, queries, outgoing requests

/** Recorders\CacheInteractions. */
export function recordCacheInteraction(hit: boolean, key: string): void {
    const timestamp = Math.floor(nowMs() / 1000);
    Pulse.lazy(() => {
        if (!shouldSample('CacheInteractions') || shouldIgnore('CacheInteractions', key)) return;
        Pulse.record(hit ? 'cache_hit' : 'cache_miss', group('CacheInteractions', key), null, timestamp).count();
    });
}

/** Recorders\SlowQueries. */
export function recordSlowQuery(query: { sql: string; time: number }, stack?: string): void {
    const timestampMs = nowMs();
    const duration = Math.trunc(query.time);
    // Fast queries never make it (checked again below, as PHP does): skip the stack walk for them.
    if (underThreshold('SlowQueries', duration, query.sql)) return;
    const location = truthy(setting('SlowQueries', 'location', true)) ? queryLocation(stack ?? new Error().stack) : null;
    let sql = query.sql;
    Pulse.lazy(() => {
        if (!shouldSample('SlowQueries') || shouldIgnore('SlowQueries', sql) || underThreshold('SlowQueries', duration, sql)) return;
        const max = Number(setting('SlowQueries', 'max_query_length', 0));
        if (max) sql = Str.limit(sql, max);
        Pulse.record('slow_query', phpJsonEncode([sql, location]), duration, Math.trunc((timestampMs - duration) / 1000)).max().count();
    });
}

/** SlowOutgoingRequests::normalizeUrl: no user info in the URL. */
export function normalizeOutgoingUrl(url: string): string {
    try {
        const u = new URL(url);
        if (u.username === '' && u.password === '' && !/^[a-z][a-z0-9+.-]*:\/\/[^/]*@/i.test(url)) return url;
        return url.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@]*@/i, '$1');
    } catch {
        return url;
    }
}

/** Recorders\SlowOutgoingRequests. */
export function recordOutgoingRequest(request: { method(): string; url(): string }, startedAtMs: number): void {
    const endedAt = nowMs();
    const timestamp = Math.floor(endedAt / 1000);
    const method = request.method();
    const uri = normalizeOutgoingUrl(request.url());
    Pulse.lazy(() => {
        const duration = endedAt - startedAtMs;
        if (!shouldSample('SlowOutgoingRequests') || shouldIgnore('SlowOutgoingRequests', uri) || underThreshold('SlowOutgoingRequests', duration, uri)) return;
        Pulse.record('slow_outgoing_request', phpJsonEncode([method, group('SlowOutgoingRequests', uri)]), duration, timestamp).max().count();
    });
}

// ---------------------------------------------------------------- servers

export interface ServerStats {
    cpu: number;
    memory: { total: number; used: number };
    storage: { directory: string; total: number; used: number }[];
}

let detectCpuUsing: (() => number) | null = null;
let detectMemoryUsing: (() => { total: number; used: number }) | null = null;
let detectStorageUsing: ((directory: string) => { total: number; free: number } | null) | null = null;

/** Servers::detectCpuUsing / detectMemoryUsing (and the disk, for tests). */
export const ServersDetection = {
    cpu(callback: (() => number) | null) {
        detectCpuUsing = callback;
    },
    memory(callback: (() => { total: number; used: number }) | null) {
        detectMemoryUsing = callback;
    },
    storage(callback: ((directory: string) => { total: number; free: number } | null) | null) {
        detectStorageUsing = callback;
    },
};

function shell(command: string): string {
    try {
        return execSync(command, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 });
    } catch {
        return '';
    }
}

function cpu(): number {
    if (detectCpuUsing) return detectCpuUsing();
    switch (process.platform) {
        case 'darwin':
            return Math.trunc(Number(shell(`top -l 1 | grep -E "^CPU" | tail -1 | awk '{ print $3 + $5 }'`).trim()) || 0);
        case 'linux':
            return Math.trunc(Number(shell(`top -bn1 | grep -E '^(%Cpu|CPU)' | awk '{ print $2 + $4 }'`).trim()) || 0);
        default: {
            const load = os.loadavg()[0] ?? 0;
            return Math.min(100, Math.trunc((load / Math.max(1, os.cpus().length)) * 100));
        }
    }
}

function memory(): { total: number; used: number } {
    if (detectMemoryUsing) return detectMemoryUsing();
    if (process.platform === 'linux') {
        try {
            const info = fs.readFileSync('/proc/meminfo', 'utf8');
            const kb = (name: string) => Number(new RegExp(`^${name}:\\s+(\\d+)`, 'm').exec(info)?.[1] ?? 0);
            const total = Math.trunc(kb('MemTotal') / 1024);
            return { total, used: total - Math.trunc(kb('MemAvailable') / 1024) };
        } catch {
            // Fall through to os.
        }
    }
    const total = Math.trunc(os.totalmem() / 1024 / 1024);
    return { total, used: total - Math.trunc(os.freemem() / 1024 / 1024) };
}

function disk(directory: string): { total: number; free: number } | null {
    if (detectStorageUsing) return detectStorageUsing(directory);
    try {
        const s = fs.statfsSync(directory);
        return { total: s.blocks * s.bsize, free: s.bavail * s.bsize };
    } catch {
        return null;
    }
}

/** Recorders\Servers: CPU, memory and disks every 15 seconds, on pulse:check's beat. */
export async function recordServer(beat: SharedBeat): Promise<void> {
    const cfg = recorderConfig('Servers');
    if (cfg === false) return;
    // Concerns\Throttling: once per 15 seconds per pulse:check instance.
    const store = Cache.store(String(config('pulse.cache', 'array') ?? 'array'));
    const key = `laravel:pulse:throttle:${beat.instance}:${RECORDERS}Servers`;
    const lastRunAt = await store.get<number | null>(key);
    if (lastRunAt !== null && lastRunAt !== undefined && Number(lastRunAt) + 15 > Math.floor(nowMs() / 1000)) return;

    const server = String(setting('Servers', 'server_name', os.hostname()));
    const slug = Str.slug(server);
    const { total: memoryTotal, used: memoryUsed } = memory();
    const usage = cpu();
    Pulse.record('cpu', slug, usage, beat.time).avg().onlyBuckets();
    Pulse.record('memory', slug, memoryUsed, beat.time).avg().onlyBuckets();
    const directories = setting<string[]>('Servers', 'directories', ['/']);
    const storage = (Array.isArray(directories) ? directories : [])
        .map((directory) => ({ directory, space: disk(directory) }))
        .filter((d): d is { directory: string; space: { total: number; free: number } } => d.space !== null)
        .map(({ directory, space }) => {
            const total = Math.trunc(Math.round(space.total / 1024 / 1024));
            return { directory, total, used: Math.trunc(Math.round(total - space.free / 1024 / 1024)) };
        });
    Pulse.set('system', slug, phpJsonEncode({ name: server, cpu: usage, memory_used: memoryUsed, memory_total: memoryTotal, storage }), beat.time);
    await store.put(key, beat.time, 15);
}
