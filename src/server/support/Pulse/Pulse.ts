/**
 * Laravel\Pulse\Pulse: the in-memory buffer recorders write to, flushed to storage by `ingest()`
 * (after each request, after each queued job, by pulse:check, and every few seconds).
 *
 *   Pulse.record('slow_job', name, 1800).max().count();
 *   Pulse.set('system', slug, json);
 *   Pulse.lazy(() => ...);                 // resolved when the buffer is ingested
 *   await Pulse.ingest();
 *   await Pulse.aggregate('slow_request', ['max', 'count'], hours(1));
 *
 * One process serves many requests at once here, so `ignore()` is per async context, and an
 * ingest takes what is in the buffer at that moment (later entries wait for the next one).
 * The ingest drivers are `storage` (the database) and `null`; `redis` is not ported.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { scoped } from '@/server/context';
import { inTransaction } from '@/server/db';
import { config } from '@/server/laravel/config';
import { nowMs } from '@/server/laravel/clock';
import { DatabaseStorage, type AggregateRow, type Graph, type Interval, type ValueRow } from './DatabaseStorage';
import { Entry, Value } from './Entry';

type Timestamp = number | Date | { getTime(): number } | null | undefined;

/** The moment a recorder passes: seconds, or a date. */
export function toTimestamp(timestamp: Timestamp): number {
    if (timestamp === null || timestamp === undefined) return Math.floor(nowMs() / 1000);
    if (typeof timestamp === 'number') return Math.trunc(timestamp);
    return Math.floor(timestamp.getTime() / 1000);
}

/** SharedBeat: what pulse:check sends every second (the Servers recorder listens). */
export interface SharedBeat {
    time: number;
    instance: string;
}

// One per process (globalThis), so every route bundle's copy of this module shares it.
const ignoring = ((globalThis as unknown as Record<symbol, unknown>)[Symbol.for('serveros.pulse.ignoring')] ??= new AsyncLocalStorage<boolean>()) as AsyncLocalStorage<boolean>;

export class PulseManager {
    protected entries: (Entry | Value)[] = [];
    protected lazyCallbacks: (() => unknown)[] = [];
    protected recording = true;
    protected filters: ((entry: Entry | Value) => boolean)[] = [];
    protected rememberedUserId: string | number | null = null;
    protected exceptionHandler: ((e: unknown) => void) | null = null;
    protected evaluatingBuffer = false;
    protected pending = new Set<Promise<unknown>>();
    protected beatListeners: ((beat: SharedBeat) => unknown)[] = [];
    protected storageInstance: DatabaseStorage | null = null;

    storage(): DatabaseStorage {
        return (this.storageInstance ??= new DatabaseStorage());
    }

    /** Swap the storage (tests). */
    useStorage(storage: DatabaseStorage | null): this {
        this.storageInstance = storage;
        return this;
    }

    protected shouldRecordNow(): boolean {
        return this.recording && ignoring.getStore() !== true;
    }

    record(type: string, key: string, value: number | null = null, timestamp: Timestamp = null): Entry {
        const entry = new Entry(toTimestamp(timestamp), String(type), String(key), value);
        if (this.shouldRecordNow()) {
            this.entries.push(entry);
            this.ingestWhenOverBufferSize();
        }
        return entry;
    }

    set(type: string, key: string, value: string, timestamp: Timestamp = null): Value {
        const item = new Value(toTimestamp(timestamp), String(type), String(key), value);
        if (this.shouldRecordNow()) {
            this.entries.push(item);
            this.ingestWhenOverBufferSize();
        }
        return item;
    }

    /** Record later, when the buffer is ingested. */
    lazy(callback: () => unknown): this {
        if (this.shouldRecordNow()) {
            this.lazyCallbacks.push(callback);
            this.ingestWhenOverBufferSize();
        }
        return this;
    }

    startRecording(): this {
        this.recording = true;
        return this;
    }

    stopRecording(): this {
        this.recording = false;
        return this;
    }

    isRecording(): boolean {
        return this.recording;
    }

    /** Run without recording (Pulse's own queries and cache reads). */
    ignore<T>(callback: () => T): T {
        return ignoring.run(true, callback);
    }

    flush(): this {
        this.entries = [];
        this.lazyCallbacks = [];
        this.rememberedUserId = null;
        return this;
    }

    filter(filter: (entry: Entry | Value) => boolean): this {
        this.filters.push(filter);
        return this;
    }

    /** What is waiting in the buffer (tests). */
    buffered(): (Entry | Value)[] {
        return [...this.entries];
    }

    wantsIngesting(): boolean {
        return this.lazyCallbacks.length > 0 || this.entries.length > 0;
    }

    /** Store the buffer. Returns how many entries were stored. */
    async ingest(): Promise<number> {
        await this.resolveLazyEntries();
        const taken = this.entries;
        this.entries = [];
        return this.ignore(async () => {
            const entries = (await this.rescue(() => taken.filter((entry) => this.filters.every((f) => f(entry))))) ?? [];
            if (entries.length === 0) {
                this.rememberedUserId = null;
                return 0;
            }
            const driver = String(config('pulse.ingest.driver', 'storage') ?? 'null');
            let count = 0;
            if (driver === 'storage') {
                count =
                    (await this.rescue(async () => {
                        await this.storage().store(entries);
                        return entries.length;
                    })) ?? 0;
                const odds = (config<number[] | null>('pulse.ingest.trim.lottery', null) ?? config<number[] | null>('pulse.ingest.trim_lottery', null) ?? [1, 1000]).map(Number);
                if (Math.random() < odds[0] / (odds[1] ?? 1)) await this.rescue(() => this.storage().trim());
            } else if (driver !== 'null') {
                await this.rescue(() => {
                    throw new Error(`Unknown ingest driver [${driver}].`);
                });
            }
            this.rememberedUserId = null;
            return count;
        });
    }

    /** Start an ingest without waiting for it (after a request); `settle()` waits for these. */
    ingestInBackground(): void {
        // Not inside the app's transaction (a sync job finishing mid-request): the next ingest
        // outside it stores these entries.
        if (!this.wantsIngesting() || inTransaction()) return;
        const run = this.ingest()
            .catch(() => 0)
            .finally(() => this.pending.delete(run));
        this.pending.add(run);
    }

    async settle(): Promise<void> {
        while (this.pending.size > 0) await Promise.all([...this.pending]);
    }

    protected ingestWhenOverBufferSize(): void {
        if (this.evaluatingBuffer) return;
        const buffer = Number(config('pulse.ingest.buffer', 5000) ?? 5000);
        if (this.entries.length + this.lazyCallbacks.length > buffer || this.entries.length > buffer) {
            this.evaluatingBuffer = true;
            this.ingestInBackground();
            this.evaluatingBuffer = false;
        }
    }

    protected async resolveLazyEntries(): Promise<void> {
        const callbacks = this.lazyCallbacks;
        this.lazyCallbacks = [];
        await this.rescue(async () => {
            for (const callback of callbacks) await callback();
        });
    }

    handleExceptionsUsing(callback: ((e: unknown) => void) | null): this {
        this.exceptionHandler = callback;
        return this;
    }

    /** Run a callback; a failure goes to the exception handler (none by default) and yields null. */
    async rescue<T>(callback: () => T | Promise<T>): Promise<T | null> {
        try {
            return await callback();
        } catch (e) {
            this.exceptionHandler?.(e);
            return null;
        }
    }

    /** The signed-in user's id now, or the one remembered at sign-out. */
    resolveAuthenticatedUserId(): string | number | null {
        const request = scoped<{ user(): { id?: unknown } | null | undefined }>('request');
        const user = request?.user();
        if (user && user.id !== undefined && user.id !== null) return user.id as string | number;
        return this.rememberedUserId;
    }

    rememberUser(user: { id?: unknown }): this {
        this.rememberedUserId = (user.id as string | number | undefined) ?? null;
        return this;
    }

    onBeat(listener: (beat: SharedBeat) => unknown): () => void {
        this.beatListeners.push(listener);
        return () => {
            const i = this.beatListeners.indexOf(listener);
            if (i >= 0) this.beatListeners.splice(i, 1);
        };
    }

    async beat(beat: SharedBeat): Promise<void> {
        for (const listener of [...this.beatListeners]) await this.rescue(() => listener(beat));
    }

    // Storage reads, never recorded themselves.

    values(type: string, keys: string[] | null = null): Promise<Map<string, ValueRow>> {
        return this.ignore(() => this.storage().values(type, keys));
    }

    graph(types: string[], aggregate: string, interval: Interval): Promise<Graph> {
        return this.ignore(() => this.storage().graph(types, aggregate, interval));
    }

    aggregate(type: string, aggregates: string | string[], interval: Interval, orderBy: string | null = null, direction: 'asc' | 'desc' = 'desc', limit = 101): Promise<AggregateRow[]> {
        return this.ignore(() => this.storage().aggregate(type, aggregates, interval, orderBy, direction, limit));
    }

    aggregateTypes(types: string | string[], aggregate: string, interval: Interval, orderBy: string | null = null, direction: 'asc' | 'desc' = 'desc', limit = 101): Promise<AggregateRow[]> {
        return this.ignore(() => this.storage().aggregateTypes(types, aggregate, interval, orderBy, direction, limit));
    }

    aggregateTotal(types: string | string[], aggregate: string, interval: Interval): Promise<number | Record<string, number | null>> {
        return this.ignore(() => this.storage().aggregateTotal(types, aggregate, interval));
    }

    trim(): Promise<void> {
        return this.ignore(() => this.storage().trim());
    }

    purge(types: string[] | null = null): Promise<void> {
        return this.ignore(() => this.storage().purge(types));
    }
}

const KEY = Symbol.for('serveros.pulse');
const g = globalThis as unknown as Record<symbol, PulseManager | undefined>;

/** The process's Pulse (the facade). */
export const Pulse: PulseManager = (g[KEY] ??= new PulseManager());
