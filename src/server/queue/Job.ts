/**
 * The base class for queued jobs: Laravel's `implements ShouldQueue` + the Dispatchable,
 * Queueable and InteractsWithQueue traits in one place.
 *
 * PHP:
 *   class SendNtfy implements ShouldQueue {
 *       use Dispatchable, InteractsWithQueue, Queueable;
 *       public int $tries = 3;
 *       public array $backoff = [10, 60];
 *       public function __construct(public string $title, public string $message) {}
 *       public function handle(): void { ... }
 *   }
 *   SendNtfy::dispatch('Hi', 'There')->delay(now()->addSeconds(5));
 *
 * TS:
 *   export class SendNtfy extends Job {
 *       static override phpClass = 'App\\Jobs\\SendNtfy';
 *       override tries = 3;
 *       override backoff = [10, 60];
 *       constructor(public title: string, public message: string) { super(); }
 *       override async handle(): Promise<void> { ... }
 *   }
 *   await SendNtfy.dispatch('Hi', 'There').delay(now().addSeconds(5));
 *
 * Differences forced by JS (a property and a method can't share a name):
 *   - Laravel's `$job->delay` property is `delaySeconds`; `$job->afterCommit` is `dispatchAfterCommit`.
 *     The fluent methods keep their names: `delay()`, `afterCommit()`, `beforeCommit()`, `onQueue()`, `onConnection()`.
 *   - `ShouldQueue` is `static shouldQueue = true` (the default here; set false for a plain
 *     Dispatchable command like HandleSlackRequest). `ShouldBeUnique` is `static shouldBeUnique = true`
 *     with `uniqueFor` / `uniqueId()`.
 *   - PHP dispatches when the PendingDispatch is destructed. Here the PendingDispatch is a
 *     thenable: `await X.dispatch(...)` dispatches and surfaces errors (sync queue exceptions
 *     bubble like Laravel's). Not awaiting still dispatches on the next microtask; errors are
 *     then reported (report()) instead of thrown. Always `await` in ported code.
 *
 * Jobs are serialised by their own properties (see serialize.ts); restoring doesn't run the
 * constructor. Keep job state in plain public fields (models are fine, they are re-fetched).
 */
import { Carbon } from '@/server/laravel/carbon';
import { registerPhpClass } from './serialize';
import type { QueueJobHandle } from './QueueJob';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type JobConstructor<T extends Job = Job, A extends any[] = any[]> = (new (...args: A) => T) & typeof Job;

export type DelayValue = number | Date | null;

const handles = new WeakMap<Job, QueueJobHandle>();

export abstract class Job {
    /** The PHP class (payload displayName, failed_jobs, fakes, registries). */
    static phpClass = '';
    /** implements ShouldQueue. */
    static shouldQueue = true;
    /** implements ShouldBeUnique (lock taken at dispatch, released once handled). */
    static shouldBeUnique = false;
    /** implements ShouldBeUniqueUntilProcessing (lock released before handle()). */
    static uniqueUntilProcessing = false;

    // ---- Queueable
    connection: string | null = null;
    queue: string | null = null;
    /** Laravel's `$delay` (seconds or a moment). */
    delaySeconds: DelayValue = null;
    /** Laravel's `$afterCommit`. */
    dispatchAfterCommit: boolean | null = null;

    // ---- job options read into the payload (null = the worker's default)
    tries: number | null = null;
    timeout: number | null = null;
    backoff: number | number[] | null = null;
    maxExceptions: number | null = null;
    failOnTimeout = false;
    deleteWhenMissingModels = false;
    /** ShouldBeUnique: seconds the lock lives (0 = until released). */
    uniqueFor = 0;
    /** Set when the unique lock was taken at dispatch. */
    uniqueLockOwner: string | null = null;

    constructor() {
        registerPhpClass(this.constructor as typeof Job);
    }

    abstract handle(): Promise<void> | void;

    /** Called once the job has failed for good (`public function failed(Throwable $e)`). */
    failed?(error: unknown): Promise<void> | void;

    /** ShouldBeUnique: the id that makes two jobs "the same" (default ''). */
    uniqueId?(): string | number;

    // ---------------------------------------------------------------- Queueable

    onConnection(connection: string | null): this {
        this.connection = connection;
        return this;
    }

    onQueue(queue: string | null): this {
        this.queue = queue;
        return this;
    }

    allOnQueue(queue: string | null): this {
        return this.onQueue(queue);
    }

    delay(delay: DelayValue): this {
        this.delaySeconds = delay instanceof Carbon ? new Date(delay.getTime()) : delay;
        return this;
    }

    withoutDelay(): this {
        this.delaySeconds = 0;
        return this;
    }

    afterCommit(): this {
        this.dispatchAfterCommit = true;
        return this;
    }

    beforeCommit(): this {
        this.dispatchAfterCommit = false;
        return this;
    }

    // ---------------------------------------------------------------- InteractsWithQueue

    /** Bound by the worker / sync queue while the job runs. */
    setJob(job: QueueJobHandle | null): this {
        if (job) handles.set(this, job);
        else handles.delete(this);
        return this;
    }

    get job(): QueueJobHandle | null {
        return handles.get(this) ?? null;
    }

    attempts(): number {
        return this.job?.attempts() ?? 1;
    }

    async release(delay: number | Date = 0): Promise<void> {
        await this.job?.release(typeof delay === 'number' ? delay : Math.max(0, Math.round((delay.getTime() - Date.now()) / 1000)));
    }

    async delete(): Promise<void> {
        await this.job?.delete();
    }

    async fail(error?: unknown): Promise<void> {
        await this.job?.fail(error ?? new Error('Job failed.'));
    }

    // ---------------------------------------------------------------- Dispatchable

    /** `X::dispatch(...)`: queue it (or run it now when not ShouldQueue). */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    static dispatch<T extends Job, A extends any[]>(this: new (...args: A) => T, ...args: A): PendingDispatch<T> {
        return new PendingDispatch(new this(...args));
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    static dispatchIf<T extends Job, A extends any[]>(this: new (...args: A) => T, condition: unknown, ...args: A): PendingDispatch<T> | null {
        return condition ? new PendingDispatch(new this(...args)) : null;
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    static dispatchUnless<T extends Job, A extends any[]>(this: new (...args: A) => T, condition: unknown, ...args: A): PendingDispatch<T> | null {
        return condition ? null : new PendingDispatch(new this(...args));
    }

    /** `X::dispatchSync(...)`: run now in this process (the sync connection). */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    static async dispatchSync<T extends Job, A extends any[]>(this: new (...args: A) => T, ...args: A): Promise<void> {
        const { Bus } = await import('./Bus');
        await Bus.dispatchSync(new this(...args));
    }

    /** `X::dispatchAfterResponse(...)`: run once the HTTP response is done (now, outside a request). */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    static dispatchAfterResponse<T extends Job, A extends any[]>(this: new (...args: A) => T, ...args: A): PendingDispatch<T> {
        return new PendingDispatch(new this(...args)).afterResponse();
    }
}

/**
 * Illuminate\Foundation\Bus\PendingDispatch: chain options, then it dispatches once
 * (on `await`, or on the next microtask when nobody awaits it).
 */
export class PendingDispatch<T extends Job> implements PromiseLike<void> {
    private promise: Promise<void> | null = null;
    private awaited = false;
    private dispatchAfterResponse = false;

    constructor(readonly job: T) {
        queueMicrotask(() => {
            this.flush().catch(async (e: unknown) => {
                if (this.awaited) return;
                const { report } = await import('@/server/log');
                report(e);
            });
        });
    }

    delay(delay: DelayValue): this {
        this.job.delay(delay);
        return this;
    }
    onQueue(queue: string | null): this {
        this.job.onQueue(queue);
        return this;
    }
    onConnection(connection: string | null): this {
        this.job.onConnection(connection);
        return this;
    }
    afterCommit(): this {
        this.job.afterCommit();
        return this;
    }
    beforeCommit(): this {
        this.job.beforeCommit();
        return this;
    }
    afterResponse(): this {
        this.dispatchAfterResponse = true;
        return this;
    }

    private flush(): Promise<void> {
        this.promise ??= import('./Bus').then(({ Bus }) => Bus.dispatchPending(this.job, this.dispatchAfterResponse));
        return this.promise;
    }

    then<R1 = void, R2 = never>(onFulfilled?: ((value: void) => R1 | PromiseLike<R1>) | null, onRejected?: ((reason: unknown) => R2 | PromiseLike<R2>) | null): Promise<R1 | R2> {
        this.awaited = true;
        return this.flush().then(onFulfilled, onRejected);
    }

    catch<R = never>(onRejected: (reason: unknown) => R | PromiseLike<R>): Promise<void | R> {
        this.awaited = true;
        return this.flush().catch(onRejected);
    }
}

export function isJob(value: unknown): value is Job {
    return value instanceof Job;
}

/** Whether a job instance/class is ShouldQueue. */
export function shouldQueue(job: object): boolean {
    const cls = job.constructor as { shouldQueue?: boolean };
    return cls.shouldQueue === true;
}
