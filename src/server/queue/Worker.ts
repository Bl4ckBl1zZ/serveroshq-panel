/**
 * The queue worker (Illuminate\Queue\Worker + WorkCommand): pop a job, run it, and on
 * an exception release it with backoff or fail it for good once it has used its tries.
 *
 *   const worker = new Worker();
 *   await worker.daemon('database', 'default', { sleep: 1, maxTries: 3, maxTime: 3600 }, () => stopping);
 *   await worker.runNextJob('database', 'default', options);     // one job (queue:work --once)
 *
 * Semantics kept from Laravel:
 *   - maxTries: the job's `tries` (payload maxTries) or --tries; attempts count reservations.
 *     A job popped with attempts > maxTries fails with MaxAttemptsExceededException.
 *   - backoff: the job's `backoff` ("10,60": the n-th retry waits the n-th value, the last
 *     repeats) or --backoff.
 *   - failure: job.failed(error) is called, the row is deleted and written to failed_jobs.
 *   - timeout: the job's `timeout` or --timeout (60). Node can't kill a running async
 *     function: a job that overruns is treated as having thrown TimeoutExceededException
 *     (released or failed by the rules above). PHP's worker then kills itself (the job may
 *     still be running); here daemon() returns 'timeout' and the caller ends the process with
 *     exit code 1, so the supervisor starts a clean one and the overrun job stops with it.
 */
import { report } from '@/server/log';
import { Edition } from '@/server/support/Edition';
import type { QueueJobHandle } from './QueueJob';
import { QueueEvents } from './QueueJob';
import { Queue } from './QueueManager';
import { FailedJobs } from './FailedJobs';

export interface WorkerOptions {
    /** Seconds to sleep when no job is available. */
    sleep: number;
    /** Default tries for jobs that don't set `tries` (0 = unlimited). */
    maxTries: number;
    /** Default timeout in seconds for jobs that don't set `timeout` (0 = none). */
    timeout: number;
    /** Default backoff (seconds, or "10,60") for jobs that don't set `backoff`. */
    backoff: number | string;
    /** Stop after this many seconds (0 = never). */
    maxTime: number;
    /** Stop after this many jobs (0 = never). */
    maxJobs: number;
    /** Stop when the queue is empty. */
    stopWhenEmpty: boolean;
    /** Seconds to rest between jobs. */
    rest: number;
}

export const defaultWorkerOptions: WorkerOptions = {
    sleep: 3,
    maxTries: 1,
    timeout: 60,
    backoff: 0,
    maxTime: 0,
    maxJobs: 0,
    stopWhenEmpty: false,
    rest: 0,
};

export class MaxAttemptsExceededException extends Error {
    constructor(job: QueueJobHandle) {
        super(`${job.resolveName()} has been attempted too many times.`);
        this.name = 'MaxAttemptsExceededException';
    }
}

export class TimeoutExceededException extends Error {
    constructor(job: QueueJobHandle) {
        super(`${job.resolveName()} has timed out.`);
        this.name = 'TimeoutExceededException';
    }
}

const sleep = (seconds: number) => new Promise<void>((resolve) => setTimeout(resolve, seconds * 1000));

/** Worker::calculateBackoff: the delay before the next attempt. */
export function calculateBackoff(job: QueueJobHandle, options: Pick<WorkerOptions, 'backoff'>): number {
    const raw = job.backoff() ?? options.backoff;
    const list = String(raw ?? 0)
        .split(',')
        .map((v) => Number.parseInt(v.trim(), 10) || 0);
    const index = Math.max(0, job.attempts() - 1);
    return list[index] ?? list[list.length - 1] ?? 0;
}

export type WorkerExit = 'max-time' | 'max-jobs' | 'empty' | 'stopped' | 'restart' | 'timeout';

/** The cache key queue:restart writes (Illuminate\Queue\Console\RestartCommand). */
export const QUEUE_RESTART_KEY = 'illuminate:queue:restart';

/** Worker::getTimestampOfLastQueueRestart: what queue:restart last wrote, on the default cache store. */
export async function lastQueueRestart(): Promise<unknown> {
    try {
        const { Cache } = await import('@/server/laravel/cache');
        return await Cache.get(QUEUE_RESTART_KEY);
    } catch (e) {
        report(e);
        return null;
    }
}

export class Worker {
    /** Jobs processed since daemon() started. */
    processed = 0;
    /** Whether the last job processed ran past its timeout (Worker::kill in PHP). */
    timedOut = false;
    private unhookFailures: (() => void) | null = null;

    /** WorkCommand::listenForEvents: failed jobs go to failed_jobs. */
    listenForFailures(): void {
        this.unhookFailures ??= QueueEvents.on('failed', async (job, error) => {
            try {
                await FailedJobs.log(job.getConnectionName(), job.getQueue(), job.getRawBody(), error);
            } catch (e) {
                report(e);
            }
        });
    }

    stopListening(): void {
        this.unhookFailures?.();
        this.unhookFailures = null;
    }

    async daemon(connectionName: string, queue: string, options: Partial<WorkerOptions> = {}, shouldQuit: () => boolean = () => false): Promise<WorkerExit> {
        const opts = { ...defaultWorkerOptions, ...options };
        const started = Date.now();
        this.processed = 0;
        this.listenForFailures();
        const lastRestart = await lastQueueRestart();
        let nextHealthCheck = 0;
        try {
            for (;;) {
                if (shouldQuit()) return 'stopped';
                // queue:restart: stop so the supervisor starts the worker again on fresh code and settings.
                if ((await lastQueueRestart()) !== lastRestart) return 'restart';
                if (Date.now() >= nextHealthCheck && Edition.selfHosted()) {
                    nextHealthCheck = Date.now() + 300_000;
                    try {
                        const { PanelHealth } = await import('@/server/support/Health/PanelHealth');
                        await PanelHealth.checkScheduler();
                    } catch (error) {
                        report(error);
                    }
                }
                const job = await this.getNextJob(connectionName, queue);
                if (job) {
                    await this.process(connectionName, job, opts);
                    this.processed++;
                    // The overrun job may still be running: stop, as PHP's worker kills itself.
                    if (this.timedOut) return 'timeout';
                    if (opts.rest > 0) await sleep(opts.rest);
                } else {
                    if (opts.stopWhenEmpty) return 'empty';
                    await this.sleepUnless(opts.sleep, shouldQuit);
                }
                if (opts.maxJobs > 0 && this.processed >= opts.maxJobs) return 'max-jobs';
                if (opts.maxTime > 0 && Date.now() - started >= opts.maxTime * 1000) return 'max-time';
            }
        } finally {
            this.stopListening();
        }
    }

    private async sleepUnless(seconds: number, shouldQuit: () => boolean): Promise<void> {
        const until = Date.now() + seconds * 1000;
        while (Date.now() < until && !shouldQuit()) await sleep(Math.min(0.25, (until - Date.now()) / 1000));
    }

    /** queue:work --once. Returns whether a job was found. */
    async runNextJob(connectionName: string, queue: string, options: Partial<WorkerOptions> = {}): Promise<boolean> {
        const opts = { ...defaultWorkerOptions, ...options };
        const job = await this.getNextJob(connectionName, queue);
        if (!job) return false;
        this.listenForFailures();
        try {
            await this.process(connectionName, job, opts);
        } finally {
            this.stopListening();
        }
        return true;
    }

    async getNextJob(connectionName: string, queue: string): Promise<QueueJobHandle | null> {
        const connection = Queue.realManager().connection(connectionName);
        for (const name of queue.split(',')) {
            try {
                const job = await connection.pop(name);
                if (job) return job;
            } catch (e) {
                report(e);
                return null;
            }
        }
        return null;
    }

    /** Worker::process. Never throws: failures are recorded, not raised. */
    async process(connectionName: string, job: QueueJobHandle, options: WorkerOptions): Promise<void> {
        this.timedOut = false;
        try {
            await QueueEvents.emit('processing', job);
            await this.markJobAsFailedIfAlreadyExceedsMaxAttempts(job, options.maxTries);
            if (job.isDeleted()) return;
            await this.runWithTimeout(job, options);
            await QueueEvents.emit('processed', job);
        } catch (e) {
            if (e instanceof TimeoutExceededException) this.timedOut = true;
            await this.handleJobException(job, options, e);
        }
    }

    private async runWithTimeout(job: QueueJobHandle, options: WorkerOptions): Promise<void> {
        const seconds = job.timeout() ?? options.timeout;
        if (!seconds || seconds <= 0) {
            await job.fire();
            return;
        }
        let timer: ReturnType<typeof setTimeout> | undefined;
        const timeout = new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new TimeoutExceededException(job)), seconds * 1000);
        });
        const run = job.fire();
        run.catch(() => undefined); // if the timeout wins, the late rejection is not unhandled
        try {
            await Promise.race([run, timeout]);
        } finally {
            clearTimeout(timer);
        }
    }

    private async handleJobException(job: QueueJobHandle, options: WorkerOptions, error: unknown): Promise<void> {
        try {
            if (!job.hasFailed()) {
                await this.markJobAsFailedIfWillExceedMaxAttempts(job, options.maxTries, error);
            }
            await QueueEvents.emit('exceptionOccurred', job, error);
        } catch (e) {
            report(e);
        } finally {
            if (!job.isDeleted() && !job.isReleased() && !job.hasFailed()) {
                try {
                    await job.release(calculateBackoff(job, options));
                    await QueueEvents.emit('releasedAfterException', job, error);
                } catch (e) {
                    report(e);
                }
            }
        }
        if (!(error instanceof MaxAttemptsExceededException)) report(error);
    }

    private async markJobAsFailedIfAlreadyExceedsMaxAttempts(job: QueueJobHandle, defaultTries: number): Promise<void> {
        const maxTries = job.maxTries() ?? defaultTries;
        if (maxTries === 0 || job.attempts() <= maxTries) return;
        const e = new MaxAttemptsExceededException(job);
        await this.failJob(job, e);
        throw e;
    }

    private async markJobAsFailedIfWillExceedMaxAttempts(job: QueueJobHandle, defaultTries: number, error: unknown): Promise<void> {
        const maxTries = job.maxTries() ?? defaultTries;
        if (maxTries > 0 && job.attempts() >= maxTries) await this.failJob(job, error);
        else if (error instanceof TimeoutExceededException && job.shouldFailOnTimeout()) await this.failJob(job, error);
    }

    private async failJob(job: QueueJobHandle, error: unknown): Promise<void> {
        await job.fail(error);
    }
}
