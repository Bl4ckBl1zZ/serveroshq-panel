/**
 * Queue connections (Illuminate\Queue\SyncQueue, DatabaseQueue, RedisQueue) and their job
 * handles (SyncJob, DatabaseJob, RedisJob).
 *
 *   sync:      push() runs the job now, through serialise -> unserialise like Laravel;
 *              an exception calls the job's failed() and is rethrown to the dispatcher.
 *   database:  rows in `jobs` (queue, payload, attempts, reserved_at, available_at, created_at),
 *              popped by queue:work. A reserved row whose reservation is older than
 *              `retry_after` (90 s) is handed out again, as in Laravel.
 *
 *   redis:     Laravel's layout on the REDIS_QUEUE_CONNECTION connection: `queues:<name>` (a
 *              list), `:delayed` and `:reserved` (sorted sets by time), `:notify`, moved by
 *              Laravel's own Lua scripts. A job reserved longer than `retry_after` goes back.
 *
 * Other drivers in config/queue.php (sqs, beanstalkd, deferred, background, failover) are not
 * ported: QueueManager throws for them. None is configured by the app or its install files.
 */
import { afterCommit, baseDb as typedBaseDb, db as typedDb } from '@/server/db';
import type { ExpressionBuilder } from 'kysely';
import type { AnyDb } from '@/server/orm/db';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyEb = ExpressionBuilder<any, any>;
import { config } from '@/server/laravel/config';
import { nowMs, time } from '@/server/laravel/clock';
import { Redis, type RedisConnection } from '@/server/laravel/redis';
import { Str } from '@/server/laravel/str';
import type { Job } from './Job';
import { createPayload, secondsUntil } from './payload';
import { JobQueuedListeners, QueueEvents, QueueJobHandle } from './QueueJob';

/** The queue table is named by config, so these queries are untyped. */
const baseDb = (): AnyDb => typedBaseDb() as unknown as AnyDb;
const db = (): AnyDb => typedDb() as unknown as AnyDb;

export interface QueueConnection {
    readonly connectionName: string;
    /** Push a job (honours job.dispatchAfterCommit / the connection's after_commit). */
    push(job: Job, queue?: string | null): Promise<unknown>;
    /** Push with a delay (seconds or a moment). */
    later(delay: number | Date, job: Job, queue?: string | null): Promise<unknown>;
    pushRaw(payload: string, queue?: string | null, delaySeconds?: number): Promise<unknown>;
    size(queue?: string | null): Promise<number>;
    /** Next available job, reserved for this worker (null when none). */
    pop(queue?: string | null): Promise<QueueJobHandle | null>;
    clear(queue?: string | null): Promise<number>;
    getQueue(queue?: string | null): string;
}

function connectionConfig(name: string): Record<string, unknown> {
    return (config<Record<string, unknown> | undefined>(`queue.connections.${name}`) ?? {}) as Record<string, unknown>;
}

function shouldDispatchAfterCommit(job: Job, connection: string): boolean {
    if (job.dispatchAfterCommit !== null && job.dispatchAfterCommit !== undefined) return job.dispatchAfterCommit;
    return connectionConfig(connection).after_commit === true;
}

// ------------------------------------------------------------------ sync

export class SyncJob extends QueueJobHandle {
    attempts(): number {
        return 1;
    }
    getJobId(): string {
        return '';
    }
}

export class SyncQueue implements QueueConnection {
    constructor(readonly connectionName = 'sync') {}

    getQueue(queue?: string | null): string {
        return queue ?? 'default';
    }

    async push(job: Job, queue?: string | null): Promise<void> {
        const run = () => this.executeJob(job, queue);
        if (shouldDispatchAfterCommit(job, this.connectionName)) {
            await afterCommit(run);
            return;
        }
        await run();
    }

    async later(_delay: number | Date, job: Job, queue?: string | null): Promise<void> {
        await this.push(job, queue);
    }

    async pushRaw(payload: string, queue?: string | null): Promise<void> {
        await this.runHandle(new SyncJob(this.connectionName, this.getQueue(queue), payload));
    }

    protected async executeJob(job: Job, queue?: string | null): Promise<void> {
        const payload = JSON.stringify(createPayload(job));
        await this.runHandle(new SyncJob(this.connectionName, this.getQueue(queue ?? job.queue), payload));
    }

    private async runHandle(handle: SyncJob): Promise<void> {
        await QueueEvents.emit('processing', handle);
        try {
            await handle.fire();
            await QueueEvents.emit('processed', handle);
        } catch (e) {
            await QueueEvents.emit('exceptionOccurred', handle, e);
            await handle.fail(e);
            throw e;
        }
    }

    async size(): Promise<number> {
        return 0;
    }
    async pop(): Promise<null> {
        return null;
    }
    async clear(): Promise<number> {
        return 0;
    }
}

// ------------------------------------------------------------------ deferred, background, null

/**
 * Illuminate\Queue\DeferredQueue: the job runs as on `sync`, but after the response
 * (Illuminate\Support\defer). The `background` driver is the same here: PHP runs it in a
 * separate process after the response (Concurrency's process driver); Node runs it in this one.
 */
export class DeferredQueue extends SyncQueue {
    override async push(job: Job, queue?: string | null): Promise<void> {
        const { defer } = await import('@/server/laravel/defer');
        const run = () => defer(() => this.executeJob(job, queue));
        if (shouldDispatchAfterCommit(job, this.connectionName)) await afterCommit(run);
        else await run();
    }
    override async pushRaw(payload: string, queue?: string | null): Promise<void> {
        const { defer } = await import('@/server/laravel/defer');
        await defer(() => super.pushRaw(payload, queue));
    }
}

/** Illuminate\Queue\NullQueue: pushes go nowhere. */
export class NullQueue implements QueueConnection {
    constructor(readonly connectionName = 'null') {}
    getQueue(queue?: string | null): string {
        return queue ?? 'default';
    }
    async push(): Promise<void> {}
    async later(): Promise<void> {}
    async pushRaw(): Promise<void> {}
    async size(): Promise<number> {
        return 0;
    }
    async pop(): Promise<null> {
        return null;
    }
    async clear(): Promise<number> {
        return 0;
    }
}

/**
 * Illuminate\Queue\FailoverQueue: a push goes to the first connection that takes it, the last
 * refusal is thrown when none does; reads go to the first connection.
 */
export class FailoverQueue implements QueueConnection {
    constructor(
        readonly connectionName: string,
        private readonly connections: string[],
        private readonly resolve: (name: string) => QueueConnection,
        private readonly failedOver: (connection: string, job: Job | string, error: unknown) => unknown = () => undefined,
    ) {}
    private async attempt<T>(job: Job | string, send: (c: QueueConnection) => Promise<T>): Promise<T> {
        let last: unknown = new Error(`The [${this.connectionName}] failover queue has no connections.`);
        for (const name of this.connections) {
            try {
                return await send(this.resolve(name));
            } catch (e) {
                last = e;
                await this.failedOver(name, job, e);
            }
        }
        throw last;
    }
    getQueue(queue?: string | null): string {
        return this.resolve(this.connections[0]).getQueue(queue);
    }
    push(job: Job, queue?: string | null): Promise<unknown> {
        return this.attempt(job, (c) => c.push(job, queue));
    }
    later(delay: number | Date, job: Job, queue?: string | null): Promise<unknown> {
        return this.attempt(job, (c) => c.later(delay, job, queue));
    }
    pushRaw(payload: string, queue?: string | null, delaySeconds?: number): Promise<unknown> {
        return this.attempt(payload, (c) => c.pushRaw(payload, queue, delaySeconds));
    }
    size(queue?: string | null): Promise<number> {
        return this.resolve(this.connections[0]).size(queue);
    }
    pop(queue?: string | null): Promise<QueueJobHandle | null> {
        return this.resolve(this.connections[0]).pop(queue);
    }
    clear(queue?: string | null): Promise<number> {
        return this.resolve(this.connections[0]).clear(queue);
    }
}

// ------------------------------------------------------------------ database

export interface JobRecord {
    id: number;
    queue: string;
    payload: string;
    attempts: number;
    reserved_at: number | null;
    available_at: number;
    created_at: number;
}

export class DatabaseJob extends QueueJobHandle {
    constructor(
        private readonly database: DatabaseQueue,
        readonly record: JobRecord,
        connectionName: string,
        queue: string,
    ) {
        super(connectionName, queue, record.payload);
    }

    attempts(): number {
        return Number(this.record.attempts);
    }

    getJobId(): number {
        return Number(this.record.id);
    }

    override async release(delay = 0): Promise<void> {
        await super.release(delay);
        await this.database.deleteAndRelease(this.queue, this, delay);
    }

    override async delete(): Promise<void> {
        await super.delete();
        await this.database.deleteReserved(this.getJobId());
    }
}

export class DatabaseQueue implements QueueConnection {
    constructor(
        readonly connectionName = 'database',
        private readonly options: { table?: string; queue?: string; retryAfter?: number } = {},
    ) {}

    get table(): string {
        return this.options.table ?? String(connectionConfig(this.connectionName).table ?? 'jobs');
    }

    get retryAfter(): number {
        return this.options.retryAfter ?? Number(connectionConfig(this.connectionName).retry_after ?? 90);
    }

    getQueue(queue?: string | null): string {
        return queue || this.options.queue || String(connectionConfig(this.connectionName).queue ?? 'default');
    }

    async push(job: Job, queue?: string | null): Promise<number | void> {
        return this.enqueue(job, queue ?? job.queue, 0);
    }

    async later(delay: number | Date, job: Job, queue?: string | null): Promise<number | void> {
        return this.enqueue(job, queue ?? job.queue, secondsUntil(delay, nowMs()));
    }

    private async enqueue(job: Job, queue: string | null | undefined, delay: number): Promise<number | void> {
        const created = createPayload(job);
        const payload = JSON.stringify(created);
        // JobQueued, once the row is written.
        const queued = async () => {
            for (const listener of JobQueuedListeners) await listener({ connectionName: this.connectionName, job, payload: created });
        };
        if (shouldDispatchAfterCommit(job, this.connectionName)) {
            await afterCommit(async () => {
                await this.pushToDatabase(queue, payload, delay);
                await queued();
            });
            return;
        }
        const id = await this.pushToDatabase(queue, payload, delay);
        await queued();
        return id;
    }

    async pushRaw(payload: string, queue?: string | null, delaySeconds = 0): Promise<number> {
        return this.pushToDatabase(queue, payload, delaySeconds);
    }

    /**
     * Insert a row. Like Laravel's database queue (same connection), a job pushed inside
     * DB::transaction() is written in that transaction and only appears if it commits.
     */
    async pushToDatabase(queue: string | null | undefined, payload: string, delay = 0, attempts = 0): Promise<number> {
        const at = time();
        const result = await db()
            .insertInto(this.table)
            .values({ queue: this.getQueue(queue), attempts, reserved_at: null, available_at: at + delay, created_at: at, payload })
            .executeTakeFirst();
        return Number(result.insertId ?? 0);
    }

    async size(queue?: string | null): Promise<number> {
        const row = (await baseDb()
            .selectFrom(this.table)
            .select((eb: AnyEb) => eb.fn.countAll().as('n'))
            .where('queue', '=', this.getQueue(queue))
            .executeTakeFirst()) as { n: unknown } | undefined;
        return Number(row?.n ?? 0);
    }

    async clear(queue?: string | null): Promise<number> {
        const r = await baseDb().deleteFrom(this.table).where('queue', '=', this.getQueue(queue)).executeTakeFirst();
        return Number(r.numDeletedRows);
    }

    /**
     * Reserve the next job: available (unreserved, available_at <= now) or reserved longer
     * than retry_after ago. The reservation is a conditional UPDATE (no SKIP LOCKED on
     * SQLite), so two workers can't take the same row.
     */
    async pop(queue?: string | null): Promise<DatabaseJob | null> {
        const name = this.getQueue(queue);
        for (let tries = 0; tries < 5; tries++) {
            const at = time();
            const expiration = at - this.retryAfter;
            const record = (await baseDb()
                .selectFrom(this.table)
                .selectAll()
                .where('queue', '=', name)
                .where((eb: AnyEb) =>
                    eb.or([eb.and([eb('reserved_at', 'is', null), eb('available_at', '<=', at)]), eb('reserved_at', '<=', expiration)]),
                )
                .orderBy('id', 'asc')
                .limit(1)
                .executeTakeFirst()) as JobRecord | undefined;
            if (!record) return null;

            const updated = await baseDb()
                .updateTable(this.table)
                .set((eb: AnyEb) => ({ reserved_at: at, attempts: eb('attempts', '+', 1) }))
                .where('id', '=', record.id)
                .where((eb: AnyEb) =>
                    eb.or([eb.and([eb('reserved_at', 'is', null), eb('available_at', '<=', at)]), eb('reserved_at', '<=', expiration)]),
                )
                .executeTakeFirst();
            if (Number(updated.numUpdatedRows) !== 1) continue; // another worker took it

            const reserved: JobRecord = { ...record, reserved_at: at, attempts: Number(record.attempts) + 1 };
            return new DatabaseJob(this, reserved, this.connectionName, name);
        }
        return null;
    }

    async deleteReserved(id: number): Promise<void> {
        await baseDb().deleteFrom(this.table).where('id', '=', id).execute();
    }

    /** Release: delete the reserved row and push the payload again with its attempts. */
    async deleteAndRelease(queue: string, job: DatabaseJob, delay: number): Promise<void> {
        await baseDb()
            .transaction()
            .execute(async (trx: AnyDb) => {
                await trx.deleteFrom(this.table).where('id', '=', job.getJobId()).execute();
                const at = time();
                await trx
                    .insertInto(this.table)
                    .values({ queue: this.getQueue(queue), attempts: job.attempts(), reserved_at: null, available_at: at + delay, created_at: at, payload: job.getRawBody() })
                    .execute();
            });
    }
}

// ------------------------------------------------------------------ redis

export class RedisJob extends QueueJobHandle {
    private readonly decoded: { id?: string; attempts?: number };

    /**
     * `job` is the payload as it sat in the ready list, `reserved` the copy in the reserved set
     * (attempts + 1): deleting or releasing the job needs that exact string.
     */
    constructor(
        private readonly redis: RedisQueue,
        job: string,
        readonly reserved: string,
        connectionName: string,
        queue: string,
    ) {
        super(connectionName, queue, job);
        this.decoded = JSON.parse(job) as { id?: string; attempts?: number };
    }

    attempts(): number {
        return Number(this.decoded.attempts ?? 0) + 1;
    }

    getJobId(): string | null {
        return this.decoded.id ?? null;
    }

    getReservedJob(): string {
        return this.reserved;
    }

    override async release(delay = 0): Promise<void> {
        await super.release(delay);
        await this.redis.deleteAndRelease(this.queue, this, delay);
    }

    override async delete(): Promise<void> {
        await super.delete();
        await this.redis.deleteReserved(this.queue, this);
    }
}

export class RedisQueue implements QueueConnection {
    constructor(
        readonly connectionName = 'redis',
        private readonly options: { connection?: string; queue?: string; retryAfter?: number | null; blockFor?: number | null; migrationBatchSize?: number } = {},
    ) {}

    private cfg(): Record<string, unknown> {
        return connectionConfig(this.connectionName);
    }

    redis(): RedisConnection {
        return Redis.connection(this.options.connection ?? (this.cfg().connection ? String(this.cfg().connection) : 'default'));
    }

    get retryAfter(): number | null {
        if (this.options.retryAfter !== undefined) return this.options.retryAfter;
        const v = this.cfg().retry_after;
        return v === null ? null : Number(v ?? 60);
    }

    get blockFor(): number | null {
        if (this.options.blockFor !== undefined) return this.options.blockFor;
        const v = this.cfg().block_for;
        return v === null || v === undefined ? null : Number(v);
    }

    private get migrationBatchSize(): number {
        return this.options.migrationBatchSize ?? Number(this.cfg().migration_batch_size ?? -1);
    }

    private queueName(queue?: string | null): string {
        return queue || this.options.queue || String(this.cfg().queue ?? 'default');
    }

    /** `queues:<name>`, Laravel's key for a queue. */
    getQueue(queue?: string | null): string {
        return `queues:${this.queueName(queue)}`;
    }

    async push(job: Job, queue?: string | null): Promise<string | void> {
        return this.enqueue(job, queue ?? job.queue, 0);
    }

    async later(delay: number | Date, job: Job, queue?: string | null): Promise<string | void> {
        return this.enqueue(job, queue ?? job.queue, secondsUntil(delay, nowMs()));
    }

    private async enqueue(job: Job, queue: string | null | undefined, delay: number): Promise<string | void> {
        // RedisQueue::createPayloadArray adds an id and the attempts the pop script counts.
        const created = { ...createPayload(job), id: Str.random(32), attempts: 0 };
        const payload = JSON.stringify(created);
        const write = async () => {
            if (delay > 0) await this.redis().queueLater(this.getQueue(queue), time() + delay, payload);
            else await this.redis().queuePush(this.getQueue(queue), payload);
            for (const listener of JobQueuedListeners) await listener({ connectionName: this.connectionName, job, payload: created });
        };
        if (shouldDispatchAfterCommit(job, this.connectionName)) {
            await afterCommit(write);
            return;
        }
        await write();
        return created.id;
    }

    async pushRaw(payload: string, queue?: string | null, delaySeconds = 0): Promise<string | null> {
        if (delaySeconds > 0) await this.redis().queueLater(this.getQueue(queue), time() + delaySeconds, payload);
        else await this.redis().queuePush(this.getQueue(queue), payload);
        try {
            return (JSON.parse(payload) as { id?: string }).id ?? null;
        } catch {
            return null;
        }
    }

    async size(queue?: string | null): Promise<number> {
        return this.redis().queueSize(this.getQueue(queue));
    }

    async clear(queue?: string | null): Promise<number> {
        return this.redis().queueClear(this.getQueue(queue));
    }

    /** Due delayed jobs and expired reservations back onto the list (RedisQueue::migrate). */
    private async migrate(key: string): Promise<void> {
        await this.redis().queueMigrate(`${key}:delayed`, key, time(), this.migrationBatchSize);
        if (this.retryAfter !== null) await this.redis().queueMigrate(`${key}:reserved`, key, time(), this.migrationBatchSize);
    }

    async pop(queue?: string | null): Promise<RedisJob | null> {
        const key = this.getQueue(queue);
        await this.migrate(key);
        const reserveUntil = time() + (this.retryAfter ?? 0);
        let [job, reserved] = await this.redis().queuePop(key, reserveUntil);
        if (!job && this.blockFor !== null && (await this.redis().blpop(`${key}:notify`, this.blockFor))) {
            [job, reserved] = await this.redis().queuePop(key, time() + (this.retryAfter ?? 0));
        }
        if (!job || !reserved) return null;
        return new RedisJob(this, job, reserved, this.connectionName, this.queueName(queue));
    }

    async deleteReserved(queue: string, job: RedisJob): Promise<void> {
        await this.redis().zrem(`${this.getQueue(queue)}:reserved`, job.getReservedJob());
    }

    async deleteAndRelease(queue: string, job: RedisJob, delay: number): Promise<void> {
        await this.redis().queueRelease(this.getQueue(queue), job.getReservedJob(), time() + delay);
    }
}
