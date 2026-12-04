/**
 * PulseServiceProvider::boot: when `pulse.enabled`, connect the recorders config/pulse.php turns
 * on and flush the buffer after each request and each queued job (and every few seconds, for
 * what the scheduler records). Off (PULSE_ENABLED=false, as in the tests): Pulse records nothing.
 *
 *   bootPulse({ http: true });       // the web process (http/boot.ts)
 *   bootPulse();                     // the worker
 */
import { config } from '@/server/laravel/config';
import { nowMs } from '@/server/laravel/clock';
import { Pulse } from './Pulse';
import {
    recordCacheInteraction,
    recordException,
    recordOutgoingRequest,
    recordQueued,
    recordQueueHandle,
    recorderConfig,
    recordServer,
    recordSlowQuery,
    recordSlowRequest,
    recordUserJob,
    recordUserRequest,
    SlowJobsRecorder,
    type RecordedRequest,
} from './recorders';

const REMEMBERED_USER = 'pulse.rememberedUserId';

/**
 * Once per module graph, not per process: Next's proxy and route handler each load their own
 * kernel, cache, queue and database modules, and each needs the hooks on its own copies (the
 * buffer, `Pulse`, is shared through globalThis).
 */
let booted: Promise<() => void> | null = null;

function enabled(): boolean {
    const value = config<unknown>('pulse.enabled', true);
    if (typeof value === 'string') return !['', '0', 'false', 'off', 'no', '(false)'].includes(value.toLowerCase());
    return Boolean(value);
}

export function bootPulse(options: { http?: boolean } = {}): Promise<() => void> {
    return (booted ??= registerPulse(options));
}

/** A recorder never breaks what it watches (Pulse::rescue). */
function safe<A extends unknown[]>(listener: (...args: A) => unknown): (...args: A) => void {
    return (...args) => {
        try {
            listener(...args);
        } catch {
            // Dropped, as PHP drops it without an exception handler.
        }
    };
}

/**
 * Connect the recorders (Pulse::register + listenForEvents). Returns a function that disconnects
 * them again (tests).
 */
export async function registerPulse(options: { http?: boolean; interval?: boolean } = {}): Promise<() => void> {
    if (!enabled()) {
        Pulse.stopRecording();
        return () => undefined;
    }
    Pulse.startRecording();
    const offs: (() => void)[] = [];
    const on = (name: string) => recorderConfig(name) !== false;
    const remove = <T>(list: T[], item: T) => () => {
        const i = list.indexOf(item);
        if (i >= 0) list.splice(i, 1);
    };

    if (options.http) {
        const { onRequestHandled, REQUEST_STARTED_AT } = await import('@/server/http/kernel');
        const { scoped } = await import('@/server/context');
        offs.push(
            onRequestHandled((req) => {
                try {
                    const startedAt = Number(req.attributes.get(REQUEST_STARTED_AT) ?? nowMs());
                    const user = req.user() as { id?: string | number } | null | undefined;
                    const userId = (user?.id ?? (req.attributes.get(REMEMBERED_USER) as string | number | undefined) ?? null) as string | number | null;
                    const recorded = req as unknown as RecordedRequest;
                    if (on('SlowRequests')) recordSlowRequest(startedAt, recorded, userId);
                    if (on('UserRequests')) recordUserRequest(startedAt, recorded, userId);
                    // Uncaught exceptions the kernel turned into a 500 (reported in PHP).
                    if (on('Exceptions')) for (const e of scoped<unknown[]>('kernel.errors') ?? []) recordException(e);
                } catch {
                    // Pulse never breaks a request.
                }
                Pulse.ingestInBackground();
            }),
        );
        // A sign-out still counts for the user who signed out (Pulse::rememberUser).
        const { Event } = await import('@/server/events');
        const { Logout } = await import('@/server/auth/events');
        Event.listen(Logout, (event: { user?: { id?: unknown } | null }) => {
            const req = scoped<{ attributes: Map<string, unknown> }>('request');
            if (event.user && req) req.attributes.set(REMEMBERED_USER, event.user.id);
        });
    }

    if (on('Exceptions')) {
        const { reportUsing } = await import('@/server/log');
        offs.push(reportUsing(safe((e: unknown) => recordException(e))));
    }

    const { QueueEvents, JobQueuedListeners } = await import('@/server/queue/QueueJob');
    if (on('Queues')) {
        offs.push(QueueEvents.on('processing', safe((job) => recordQueueHandle('processing', job))));
        offs.push(QueueEvents.on('processed', safe((job) => recordQueueHandle('processed', job))));
        offs.push(QueueEvents.on('releasedAfterException', safe((job) => recordQueueHandle('released', job))));
        offs.push(QueueEvents.on('failed', safe((job) => recordQueueHandle('failed', job))));
    }
    if (on('SlowJobs')) {
        const slowJobs = new SlowJobsRecorder();
        offs.push(QueueEvents.on('processing', safe((job) => slowJobs.record('processing', job))));
        offs.push(QueueEvents.on('processed', safe((job) => slowJobs.record('processed', job))));
        offs.push(QueueEvents.on('releasedAfterException', safe((job) => slowJobs.record('released', job))));
        offs.push(QueueEvents.on('failed', safe((job) => slowJobs.record('failed', job))));
    }
    const queued = safe((event: { connectionName: string; job: { queue?: string | null }; payload: { uuid: string; displayName: string } }) => {
        if (on('Queues')) recordQueued(event.connectionName, event.job, event.payload);
        if (on('UserJobs')) recordUserJob(event.connectionName, event.payload);
    });
    JobQueuedListeners.push(queued);
    offs.push(remove(JobQueuedListeners, queued));
    // The worker flushes after each job (Pulse ingests on Looping in PHP).
    for (const name of ['processed', 'failed', 'releasedAfterException'] as const) offs.push(QueueEvents.on(name, safe(() => Pulse.ingestInBackground())));

    if (on('CacheInteractions')) {
        const { cacheReadListeners } = await import('@/server/laravel/cache');
        cacheReadListeners.push(recordCacheInteraction);
        offs.push(remove(cacheReadListeners, recordCacheInteraction));
    }
    if (on('SlowQueries')) {
        const { queryListeners } = await import('@/server/db/queryLog');
        const listener = (query: { sql: string; time: number }) => recordSlowQuery(query);
        queryListeners.push(listener);
        offs.push(remove(queryListeners, listener));
    }
    if (on('SlowOutgoingRequests')) {
        const { transferListeners } = await import('@/server/httpClient/PendingRequest');
        transferListeners.push(recordOutgoingRequest);
        offs.push(remove(transferListeners, recordOutgoingRequest));
    }
    if (on('Servers')) offs.push(Pulse.onBeat((beat) => recordServer(beat)));

    if (options.interval !== false) {
        const timer = setInterval(() => Pulse.ingestInBackground(), 5000);
        timer.unref?.();
        offs.push(() => clearInterval(timer));
    }

    return () => {
        for (const off of offs.reverse()) off();
    };
}
