/**
 * The command bus (Illuminate\Bus\Dispatcher) and the dispatch() helpers.
 *
 *   await dispatch(new SendNtfy('Hi', 'There'));       // dispatch(new X(...))
 *   await SendNtfy.dispatch('Hi', 'There');            // X::dispatch(...) (same thing)
 *   await dispatchSync(new ReadImport(5));             // run now, in this process
 *   await HandleSlackRequest.dispatchAfterResponse(kind, data);
 *   Bus.withoutDispatchingAfterResponses();            // tests: run those immediately
 *
 * ShouldQueue jobs go to their connection (job.connection ?? config('queue.default')),
 * others run now. dispatchAfterResponse inside an HTTP request runs the job once the
 * response is ready (the kernel's onRequestHandled hook); outside a request it runs now.
 */
import { scoped, setScoped } from '@/server/context';
import { facade } from '@/server/laravel/container';
import { shouldQueue, type Job, PendingDispatch } from './Job';
import { Queue } from './QueueManager';
import { UniqueLock, isUnique } from './UniqueLock';

const AFTER_RESPONSE = 'queue.afterResponse';
let kernelHookInstalled = false;

/**
 * An after-response callback. `deferred` ones come from defer() (Illuminate\Support\Defer\DeferredCallback):
 * like Laravel's InvokeDeferredCallbacks, they are skipped when the response is an error (400 or more),
 * unless marked `always`. Plain terminating() callbacks run whatever the response.
 */
type AfterResponse = { callback: () => unknown; deferred: boolean; always: boolean };

/** Callbacks to run once the current HTTP response is ready (app()->terminating()). */
export async function terminating(callback: () => unknown): Promise<void> {
    await afterResponse({ callback, deferred: false, always: true });
}

/** defer()'s queue: once the response is ready, and only for a successful one unless `always`. */
export async function deferred(callback: () => unknown, always = false): Promise<void> {
    await afterResponse({ callback, deferred: true, always });
}

async function afterResponse(entry: AfterResponse): Promise<void> {
    if (scoped('request') === undefined) {
        await entry.callback();
        return;
    }
    let list = scoped<AfterResponse[]>(AFTER_RESPONSE);
    if (!list) {
        list = [];
        setScoped(AFTER_RESPONSE, list);
    }
    list.push(entry);
    if (!kernelHookInstalled) {
        kernelHookInstalled = true;
        const { onRequestHandled } = await import('@/server/http/kernel');
        onRequestHandled((_req, res) => runTerminatingCallbacks(res.status));
    }
}

/**
 * Run (and clear) the current request's after-response callbacks. Errors are reported, not thrown.
 * With the response's status, deferred callbacks that aren't `always` are dropped for an error response.
 */
export async function runTerminatingCallbacks(status: number | null = null): Promise<void> {
    const list = scoped<AfterResponse[]>(AFTER_RESPONSE);
    if (!list || list.length === 0) return;
    const entries = list.splice(0, list.length);
    const failed = status !== null && status >= 400;
    for (const entry of entries) {
        if (failed && entry.deferred && !entry.always) continue;
        try {
            await entry.callback();
        } catch (e) {
            const { report } = await import('@/server/log');
            report(e);
        }
    }
}

export class Dispatcher {
    protected allowsDispatchingAfterResponses = true;

    /** dispatch($command): queue a ShouldQueue job, run anything else now. */
    async dispatch(job: Job): Promise<unknown> {
        return shouldQueue(job) ? this.dispatchToQueue(job) : this.dispatchNow(job);
    }

    /** dispatch_sync / dispatchSync: run in this process (sync connection for ShouldQueue jobs). */
    async dispatchSync(job: Job): Promise<unknown> {
        if (shouldQueue(job)) return this.dispatchToQueue(job.onConnection('sync'));
        return this.dispatchNow(job);
    }

    /** dispatchNow: call handle() directly. */
    async dispatchNow(job: Job): Promise<unknown> {
        return job.handle();
    }

    async dispatchToQueue(job: Job): Promise<unknown> {
        const queue = Queue.connection(job.connection);
        if (job.delaySeconds !== null && job.delaySeconds !== undefined) return queue.later(job.delaySeconds, job, job.queue);
        return queue.push(job, job.queue);
    }

    async dispatchAfterResponse(job: Job): Promise<void> {
        if (!this.allowsDispatchingAfterResponses) {
            await this.dispatchSync(job);
            return;
        }
        await terminating(() => this.dispatchSync(job));
    }

    /** What a PendingDispatch does when it fires: the unique lock check, then dispatch. */
    async dispatchPending(job: Job, afterResponse = false): Promise<void> {
        if (isUnique(job) && !(await UniqueLock.acquire(job))) return;
        try {
            if (afterResponse) await this.dispatchAfterResponse(job);
            else await this.dispatch(job);
        } catch (e) {
            if (isUnique(job)) await UniqueLock.release(job);
            throw e;
        }
    }

    /** Bus::withoutDispatchingAfterResponses(): dispatchAfterResponse runs at once (tests). */
    withoutDispatchingAfterResponses(): this {
        this.allowsDispatchingAfterResponses = false;
        return this;
    }

    withDispatchingAfterResponses(): this {
        this.allowsDispatchingAfterResponses = true;
        return this;
    }
}

export const Bus = facade<Dispatcher>('bus', () => new Dispatcher());

/** dispatch(new Job(...)): returns a PendingDispatch (await it). */
export function dispatch<T extends Job>(job: T): PendingDispatch<T> {
    return new PendingDispatch(job);
}

/** dispatch_sync(new Job(...)). */
export function dispatchSync(job: Job): Promise<unknown> {
    return Bus.dispatchSync(job);
}
