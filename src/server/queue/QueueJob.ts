/**
 * The queue's view of one job while it runs (Illuminate\Queue\Jobs\Job + its
 * SyncJob / DatabaseJob subclasses): attempts, release, delete, fail.
 *
 *   const handle = await queue.pop('default');   // DatabaseJob
 *   await handle.fire();                         // CallQueuedHandler::call
 *   handle.attempts(); await handle.release(10); await handle.fail(error);
 */
import type { JobPayload } from './payload';

export abstract class QueueJobHandle {
    protected deleted = false;
    protected released = false;
    protected failedFlag = false;

    constructor(
        readonly connectionName: string,
        readonly queue: string,
        readonly rawBody: string,
    ) {}

    private parsed: JobPayload | null = null;

    payload(): JobPayload {
        this.parsed ??= JSON.parse(this.rawBody) as JobPayload;
        return this.parsed;
    }

    abstract attempts(): number;
    abstract getJobId(): string | number | null;

    uuid(): string | null {
        return this.payload().uuid ?? null;
    }

    getName(): string {
        return this.payload().job;
    }

    resolveName(): string {
        return this.payload().displayName ?? this.getName();
    }

    maxTries(): number | null {
        return this.payload().maxTries ?? null;
    }

    maxExceptions(): number | null {
        return this.payload().maxExceptions ?? null;
    }

    timeout(): number | null {
        return this.payload().timeout ?? null;
    }

    retryUntil(): number | null {
        return this.payload().retryUntil ?? null;
    }

    shouldFailOnTimeout(): boolean {
        return this.payload().failOnTimeout ?? false;
    }

    /** "10,60" or 10 or null, as Laravel stores it. */
    backoff(): string | number | null {
        return this.payload().backoff ?? null;
    }

    getQueue(): string {
        return this.queue;
    }

    getConnectionName(): string {
        return this.connectionName;
    }

    getRawBody(): string {
        return this.rawBody;
    }

    async delete(): Promise<void> {
        this.deleted = true;
    }

    isDeleted(): boolean {
        return this.deleted;
    }

    async release(_delay = 0): Promise<void> {
        this.released = true;
    }

    isReleased(): boolean {
        return this.released;
    }

    isDeletedOrReleased(): boolean {
        return this.deleted || this.released;
    }

    hasFailed(): boolean {
        return this.failedFlag;
    }

    markAsFailed(): void {
        this.failedFlag = true;
    }

    /** Run the job (CallQueuedHandler::call). */
    async fire(): Promise<void> {
        const { callQueuedHandler } = await import('./CallQueuedHandler');
        await callQueuedHandler(this);
    }

    /**
     * Fail for good (Job::fail): mark failed, delete it from the queue, call the
     * job's failed() and record it in failed_jobs (the worker's FailedJobProvider).
     */
    async fail(error: unknown): Promise<void> {
        this.markAsFailed();
        if (this.deleted) return;
        try {
            await this.delete();
            const { failQueuedHandler } = await import('./CallQueuedHandler');
            await failQueuedHandler(this, error);
        } finally {
            await QueueEvents.emit('failed', this, error);
        }
    }
}

export type QueueEventName = 'processing' | 'processed' | 'exceptionOccurred' | 'failed' | 'releasedAfterException';

/**
 * JobQueued (Illuminate\Queue\Events\JobQueued): a job was pushed onto a queue connection
 * (database). Pulse's Queues and UserJobs recorders listen.
 */
export interface JobQueuedEvent {
    connectionName: string;
    /** The job object (its `queue` property is what Pulse reads). */
    job: { queue?: string | null };
    payload: JobPayload;
}
export const JobQueuedListeners: ((event: JobQueuedEvent) => unknown)[] = [];
type QueueListener = (job: QueueJobHandle, error?: unknown) => unknown;

/**
 * Queue::before / after / exceptionOccurred / failing (JobProcessing, JobProcessed,
 * JobExceptionOccurred, JobFailed). queue:work listens to `failed` to write failed_jobs,
 * as WorkCommand::logFailedJob does; the sync queue doesn't record failures.
 */
export const QueueEvents = {
    listeners: new Map<QueueEventName, QueueListener[]>(),
    on(event: QueueEventName, listener: QueueListener): () => void {
        const list = this.listeners.get(event) ?? [];
        list.push(listener);
        this.listeners.set(event, list);
        return () => {
            const i = list.indexOf(listener);
            if (i >= 0) list.splice(i, 1);
        };
    },
    async emit(event: QueueEventName, job: QueueJobHandle, error?: unknown): Promise<void> {
        for (const listener of [...(this.listeners.get(event) ?? [])]) await listener(job, error);
    },
};
