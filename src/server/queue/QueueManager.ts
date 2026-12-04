/**
 * The Queue facade (Illuminate\Queue\QueueManager) and its fake
 * (Illuminate\Support\Testing\Fakes\QueueFake).
 *
 *   await Queue.connection('database').push(job);       // low level; app code uses dispatch()
 *   await Queue.size('default');
 *
 *   // tests
 *   Queue.fake();                                      // or Queue.fake([SendNtfy]) to fake only some
 *   ...
 *   Queue.assertPushed(SendNtfy, (job) => job.title === 'Machine connected');
 *   Queue.assertPushed(WriteMachineReadme, 1);
 *   Queue.assertPushedOn('agents', DiagnoseFix);
 *   Queue.assertNotPushed(ClearMachineData);
 *   Queue.assertNothingPushed();
 *   const [job] = Queue.pushed(ClearMachineData);
 *
 * Jobs can be named by class or by PHP class name ('App\\Jobs\\SendNtfy').
 */
import { AssertionError } from 'node:assert';
import { app, facade } from '@/server/laravel/container';
import { config } from '@/server/laravel/config';
import type { Job } from './Job';
import { DatabaseQueue, DeferredQueue, FailoverQueue, NullQueue, RedisQueue, SyncQueue, type QueueConnection } from './connections';
import type { QueueJobHandle } from './QueueJob';
import { phpClassOf } from './serialize';
import { UniqueLock, isUnique, trackRelease } from './UniqueLock';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type JobRef<T extends Job = any> = string | (abstract new (...args: any[]) => T);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type PushedCallback<T extends Job = any> = (job: T, queue: string | null) => unknown;

type ConnectionFactory = (name: string, cfg: Record<string, unknown>) => QueueConnection;

export function refName(ref: JobRef): string {
    if (typeof ref === 'string') return ref;
    return (ref as unknown as { phpClass?: string }).phpClass || ref.name;
}

function matches(job: object, ref: JobRef): boolean {
    if (typeof ref === 'string') return phpClassOf(job) === ref || job.constructor.name === ref;
    return job.constructor === ref || (phpClassOf(job) !== '' && phpClassOf(job) === phpClassOf(ref as never));
}

export function assertionFailed(message: string): never {
    throw new AssertionError({ message });
}

export class QueueManager {
    protected connections = new Map<string, QueueConnection>();
    protected customCreators = new Map<string, ConnectionFactory>();

    getDefaultDriver(): string {
        return String(config('queue.default', 'database') ?? 'database');
    }

    /** A queue connection by name (default: config('queue.default')). */
    connection(name?: string | null): QueueConnection {
        const key = name || this.getDefaultDriver();
        let conn = this.connections.get(key);
        if (!conn) {
            conn = this.resolve(key);
            this.connections.set(key, conn);
        }
        return conn;
    }

    protected resolve(name: string): QueueConnection {
        const cfg = (config<Record<string, unknown> | undefined>(`queue.connections.${name}`) ??
            (name === 'sync' ? { driver: 'sync' } : name === 'database' ? { driver: 'database' } : undefined)) as Record<string, unknown> | undefined;
        if (!cfg) throw new Error(`The [${name}] queue connection has not been configured.`);
        const driver = String(cfg.driver);
        const custom = this.customCreators.get(driver);
        if (custom) return custom(name, cfg);
        switch (driver) {
            case 'sync':
                return new SyncQueue(name);
            case 'database':
                return new DatabaseQueue(name);
            case 'redis':
                return new RedisQueue(name);
            case 'deferred':
            case 'background':
                return new DeferredQueue(name);
            case 'null':
                return new NullQueue(name);
            case 'failover':
                return new FailoverQueue(name, ((cfg.connections as string[] | undefined) ?? []).map(String), (c) => this.connection(c));
            default:
                // sqs and beanstalkd need the AWS SDK or Pheanstalk, which the Laravel app doesn't install either.
                throw new Error(`Queue driver [${driver}] (connection [${name}]) needs a package the app does not install. Use QUEUE_CONNECTION=database or redis.`);
        }
    }

    /** Queue::extend(driver, factory). */
    extend(driver: string, factory: ConnectionFactory): void {
        this.customCreators.set(driver, factory);
        this.connections.clear();
    }

    push(job: Job, queue?: string | null): Promise<unknown> {
        return this.connection().push(job, queue);
    }
    pushOn(queue: string | null, job: Job): Promise<unknown> {
        return this.connection().push(job, queue);
    }
    later(delay: number | Date, job: Job, queue?: string | null): Promise<unknown> {
        return this.connection().later(delay, job, queue);
    }
    laterOn(queue: string | null, delay: number | Date, job: Job): Promise<unknown> {
        return this.connection().later(delay, job, queue);
    }
    size(queue?: string | null): Promise<number> {
        return this.connection().size(queue);
    }
    pop(queue?: string | null): Promise<QueueJobHandle | null> {
        return this.connection().pop(queue);
    }

    /** The real manager behind a fake (itself when not faked). */
    realManager(): QueueManager {
        return this;
    }

    /** Queue::fake($jobsToFake): record pushes instead of queueing them. */
    fake(jobsToFake: JobRef | JobRef[] = []): QueueFake {
        // Laravel releases the unique locks of the jobs the previous fake recorded (releaseUniqueJobLocks).
        if (this instanceof QueueFake) trackRelease(this.releaseUniqueJobLocks());
        const fake = new QueueFake(this.realManager(), Array.isArray(jobsToFake) ? jobsToFake : [jobsToFake]);
        app.instance('queue', fake);
        return fake;
    }

    // Assertions exist on the fake only; these explain what's missing.
    private notFaked(): never {
        throw new Error('Queue is not faked: call Queue.fake() first.');
    }
    assertPushed(_job: JobRef, _callbackOrTimes?: PushedCallback | number | null): void { this.notFaked(); }
    assertPushedOn(_queue: string, _job: JobRef, _callback?: PushedCallback | null): void { this.notFaked(); }
    assertPushedTimes(_job: JobRef, _times?: number): void { this.notFaked(); }
    assertNotPushed(_job: JobRef, _callback?: PushedCallback | null): void { this.notFaked(); }
    assertNothingPushed(): void { this.notFaked(); }
    assertCount(_count: number): void { this.notFaked(); }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    pushed<T extends Job = any>(_job: JobRef<T>, _callback?: PushedCallback<T> | null): T[] { return this.notFaked(); }
    hasPushed(_job: JobRef): boolean { return this.notFaked(); }
}

interface PushedJob {
    job: Job;
    queue: string | null;
}

export class QueueFake extends QueueManager implements QueueConnection {
    readonly connectionName = 'fake';
    protected jobs: PushedJob[] = [];
    protected jobsToBeQueued: JobRef[] = [];
    protected uniqueJobs: Job[] = [];

    constructor(
        protected readonly queueManager: QueueManager,
        protected jobsToFake: JobRef[] = [],
    ) {
        super();
    }

    override realManager(): QueueManager {
        return this.queueManager;
    }

    /** QueueFake::releaseUniqueJobLocks(): release the locks of the unique jobs recorded so far. */
    async releaseUniqueJobLocks(): Promise<void> {
        const jobs = this.uniqueJobs;
        this.uniqueJobs = [];
        for (const job of jobs) await UniqueLock.release(job);
    }

    /** Queue::fake()->except([...]): these still go to the real queue. */
    except(jobs: JobRef | JobRef[]): this {
        this.jobsToBeQueued = Array.isArray(jobs) ? jobs : [jobs];
        return this;
    }

    protected shouldFakeJob(job: Job): boolean {
        if (this.jobsToBeQueued.some((ref) => matches(job, ref))) return false;
        if (this.jobsToFake.length === 0) return true;
        return this.jobsToFake.some((ref) => matches(job, ref));
    }

    override connection(): this {
        return this;
    }

    getQueue(queue?: string | null): string {
        return queue ?? 'default';
    }

    override async push(job: Job, queue?: string | null): Promise<void> {
        if (this.shouldFakeJob(job)) {
            this.jobs.push({ job, queue: queue ?? null });
            if (isUnique(job)) this.uniqueJobs.push(job);
            return;
        }
        await this.queueManager.connection(job.connection).push(job, queue);
    }
    override pushOn(queue: string | null, job: Job): Promise<void> {
        return this.push(job, queue);
    }
    override later(_delay: number | Date, job: Job, queue?: string | null): Promise<void> {
        if (!this.shouldFakeJob(job)) return this.queueManager.connection(job.connection).later(_delay, job, queue) as Promise<void>;
        return this.push(job, queue);
    }
    override laterOn(queue: string | null, delay: number | Date, job: Job): Promise<void> {
        return this.later(delay, job, queue);
    }
    async pushRaw(): Promise<void> {}
    override async size(queue?: string | null): Promise<number> {
        return queue === undefined || queue === null ? this.jobs.length : this.jobs.filter((j) => j.queue === queue).length;
    }
    override async pop(): Promise<null> {
        return null;
    }
    async clear(): Promise<number> {
        const n = this.jobs.length;
        this.jobs = [];
        return n;
    }

    // ---------------------------------------------------------------- assertions

    override assertPushed(job: JobRef, callbackOrTimes: PushedCallback | number | null = null): void {
        if (typeof callbackOrTimes === 'number') {
            this.assertPushedTimes(job, callbackOrTimes);
            return;
        }
        if (this.pushed(job, callbackOrTimes).length === 0) assertionFailed(`The expected [${refName(job)}] job was not pushed.`);
    }

    override assertPushedTimes(job: JobRef, times = 1): void {
        const count = this.pushed(job).length;
        if (count !== times) assertionFailed(`The expected [${refName(job)}] job was pushed ${count} times instead of ${times} times.`);
    }

    override assertPushedOn(queue: string, job: JobRef, callback: PushedCallback | null = null): void {
        this.assertPushed(job, (j, pushedQueue) => (callback ? callback(j, pushedQueue) : true) && pushedQueue === queue);
    }

    override assertNotPushed(job: JobRef, callback: PushedCallback | null = null): void {
        if (this.pushed(job, callback).length > 0) assertionFailed(`The unexpected [${refName(job)}] job was pushed.`);
    }

    override assertNothingPushed(): void {
        if (this.jobs.length > 0) {
            const names = [...new Set(this.jobs.map((j) => phpClassOf(j.job) || j.job.constructor.name))];
            assertionFailed(`The following jobs were pushed unexpectedly:\n\n- ${names.join('\n- ')}`);
        }
    }

    override assertCount(count: number): void {
        if (this.jobs.length !== count) assertionFailed(`Expected ${count} jobs to be pushed, but found ${this.jobs.length} instead.`);
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    override pushed<T extends Job = any>(job: JobRef<T>, callback: PushedCallback<T> | null = null): T[] {
        return this.jobs
            .filter((p) => matches(p.job, job))
            .filter((p) => (callback ? callback(p.job as T, p.queue) : true))
            .map((p) => p.job as T);
    }

    override hasPushed(job: JobRef): boolean {
        return this.jobs.some((p) => matches(p.job, job));
    }

    /** Every recorded push (Laravel's pushedJobs()). */
    pushedJobs(): { job: Job; queue: string | null }[] {
        return [...this.jobs];
    }

    override fake(jobsToFake: JobRef | JobRef[] = []): QueueFake {
        return super.fake(jobsToFake);
    }
}

export const Queue = facade<QueueManager>('queue', () => new QueueManager());
