/**
 * Illuminate\Support\defer(): run a callback once the response is ready, like
 * Laravel's InvokeDeferredCallbacks middleware (which runs them in terminate(),
 * each through rescue(): an error is reported, not thrown, and the response stands).
 *
 *   await defer(() => DaemonUpdates.push(arch));
 *
 * Inside an HTTP request the callback runs after the controller returned (the
 * kernel's after-response hook, `terminating()`); outside one (a command, a
 * queued job) it runs at once, as Laravel's console kernel does on terminate.
 * A NotPortedError is reported too (the caller can't see it), so a gap shows in the log.
 */
import { terminating } from '@/server/queue/Bus';

export async function defer(callback: () => unknown): Promise<void> {
    await terminating(callback);
}
