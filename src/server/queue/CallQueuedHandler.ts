/**
 * Illuminate\Queue\CallQueuedHandler: turn a payload back into the job object, run its
 * handle(), and on final failure call its failed() method.
 *
 *   await callQueuedHandler(handle);          // what QueueJobHandle.fire() does
 *   await failQueuedHandler(handle, error);   // what QueueJobHandle.fail() does
 */
import { runScoped } from '@/server/context';
import { ModelNotFoundException } from '@/server/orm/Builder';
import type { Job } from './Job';
import type { QueueJobHandle } from './QueueJob';
import { unserializeObject } from './serialize';
import { UniqueLock, isUnique } from './UniqueLock';

/**
 * A job the PHP panel queued before the upgrade: Laravel's payload carries the command as a
 * PHP-serialised object (`data.command`, `data.commandName`), which this port can't rebuild.
 */
export class PhpQueuedJobException extends Error {
    constructor(readonly jobName: string) {
        super(
            `${jobName} was queued by the PHP panel before the upgrade and can't run on this version. ` +
                'It was not retried. If the work still matters, do it again from the panel.',
        );
        this.name = 'PhpQueuedJobException';
    }
}

/** Whether a payload was written by Laravel (CallQueuedHandler@call with a serialised command), not by this port. */
export function isPhpPayload(data: unknown): data is { commandName?: string; command: string } {
    if (!data || typeof data !== 'object') return false;
    const d = data as Record<string, unknown>;
    return typeof d.command === 'string' && typeof d.class !== 'string';
}

async function getCommand(handle: QueueJobHandle): Promise<Job> {
    await import('./registries'); // lazy class loaders for jobs, queued mail and notifications
    return unserializeObject<Job>(handle.payload().data);
}

export async function callQueuedHandler(handle: QueueJobHandle): Promise<void> {
    const data: unknown = handle.payload().data;
    if (isPhpPayload(data)) {
        // Fail it once, at once, into failed_jobs with a reason, instead of three retries that
        // each end in "Class not found".
        await handle.fail(new PhpQueuedJobException(handle.resolveName() || String(data.commandName ?? 'A job')));
        return;
    }
    let command: Job;
    try {
        command = await getCommand(handle);
    } catch (e) {
        // SerializesModels + $deleteWhenMissingModels: a vanished model just drops the job.
        if (e instanceof ModelNotFoundException && handle.payload().data.properties.deleteWhenMissingModels === true) {
            await handle.delete();
            return;
        }
        throw e;
    }
    command.setJob(handle);
    const cls = command.constructor as typeof Job;
    if (cls.uniqueUntilProcessing) await UniqueLock.release(command);

    // Each job runs in its own scope, like a fresh request (no leaking scoped state).
    await runScoped(async () => {
        await command.handle();
    });

    if (!handle.hasFailed() && !handle.isReleased() && isUnique(command) && !cls.uniqueUntilProcessing) {
        await UniqueLock.release(command);
    }
    if (!handle.isDeletedOrReleased()) await handle.delete();
}

export async function failQueuedHandler(handle: QueueJobHandle, error: unknown): Promise<void> {
    let command: Job;
    try {
        command = await getCommand(handle);
    } catch {
        return; // Can't restore it (class or model gone): nothing to call.
    }
    command.setJob(handle);
    if (isUnique(command)) await UniqueLock.release(command);
    if (typeof command.failed === 'function') {
        await runScoped(async () => {
            await command.failed!(error);
        });
    }
}
