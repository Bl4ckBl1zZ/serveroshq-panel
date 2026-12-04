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

/** Callbacks to run once the current HTTP response is ready (app()->terminating()). */
export async function terminating(callback: () => unknown): Promise<void> {
    if (scoped('request') === undefined) {
        await callback();
        return;
    }
    let list = scoped<(() => unknown)[]>(AFTER_RESPONSE);
    if (!list) {
        list = [];
        setScoped(AFTER_RESPONSE, list);
    }
    list.push(callback);
    if (!kernelHookInstalled) {
        kernelHookInstalled = true;
        const { onRequestHandled } = await import('@/server/http/kernel');
        onRequestHandled(() => runTerminatingCallbacks());
    }
}

/** Run (and clear) the current request's after-response callbacks. Errors are reported, not thrown. */
export async function runTerminatingCallbacks(): Promise<void> {
    const list = scoped<(() => unknown)[]>(AFTER_RESPONSE);
    if (!list || list.length === 0) return;
    const callbacks = list.splice(0, list.length);
    for (const cb of callbacks) {
        try {
            await cb();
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
