/**
 * Illuminate\Bus\UniqueLock: the ShouldBeUnique lock, taken when a job is dispatched
 * (even under Queue.fake(), as in Laravel) and released once the job has run or failed.
 *
 *   key: 'laravel_unique_job:App\\Jobs\\WriteMachineReadme:42'
 *   await UniqueLock.acquire(job);   // false = an identical job is already waiting
 *   await UniqueLock.release(job);
 *
 * Uses the cache store's locks (Cache.lock / Cache.restoreLock, the `cache_locks` table on
 * the database store), so web and worker processes share them.
 */
import { Cache } from '@/server/laravel/cache';
import type { Job } from './Job';
import { phpClassOf } from './serialize';

/** Releases started without waiting (Queue.fake() called again); acquire() waits for them first. */
const pendingReleases = new Set<Promise<unknown>>();

export function trackRelease(release: Promise<unknown>): void {
    const done = release.catch(() => undefined).finally(() => pendingReleases.delete(done));
    pendingReleases.add(done);
}

export const UniqueLock = {
    getKey(job: Job): string {
        const uniqueId = typeof job.uniqueId === 'function' ? job.uniqueId() : '';
        return `laravel_unique_job:${phpClassOf(job)}:${uniqueId}`;
    },

    async acquire(job: Job): Promise<boolean> {
        if (pendingReleases.size > 0) await Promise.all(pendingReleases);
        const lock = Cache.lock(UniqueLock.getKey(job), job.uniqueFor ?? 0);
        if (!(await lock.get())) return false;
        job.uniqueLockOwner = lock.owner();
        return true;
    },

    async release(job: Job): Promise<void> {
        const owner = job.uniqueLockOwner ?? '';
        if (owner !== '') {
            await Cache.restoreLock(UniqueLock.getKey(job), owner).release();
            return;
        }
        await Cache.lock(UniqueLock.getKey(job)).forceRelease();
    },
};

export function isUnique(job: Job): boolean {
    const cls = job.constructor as typeof Job;
    return cls.shouldBeUnique === true || cls.uniqueUntilProcessing === true;
}
