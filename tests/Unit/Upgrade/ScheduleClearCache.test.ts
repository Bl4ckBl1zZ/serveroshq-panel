/**
 * Upgrading from the PHP panel: a PHP scheduler stopped in the middle of a run leaves its overlap
 * lock behind, under the same name this port uses, so the new scheduler skips that task until the
 * lock expires (a day for the daily ones). `schedule:clear-cache`, as in Laravel, deletes them.
 * The names below are the ones the PHP panel wrote (port/scripts/upgrade-sim.sh).
 */
import { describe, expect, it } from 'vitest';
import { artisan } from '@/server/console/kernel';
import { buildSchedule, EventMutex } from '@/server/console/schedule';
import { Cache } from '@/server/laravel/cache';

async function event(command: string) {
    const found = (await buildSchedule()).events().find((e) => e.artisanCommand === command);
    if (!found) throw new Error(`no scheduled ${command}`);
    return found;
}

describe('overlap locks the PHP scheduler left', () => {
    it('have the names this scheduler uses', async () => {
        expect((await event('monitors:run')).mutexName()).toBe('framework/schedule-5bd623d469abc8b18a63dd26ae1287f8d0df78e1');
    });

    it('hold the task back until schedule:clear-cache deletes them', async () => {
        const monitors = await event('monitors:run');
        const backups = await event('backups:run-due');
        // What Laravel's CacheEventMutex::create leaves: a lock with some other owner.
        expect(await Cache.lock(monitors.mutexName(), monitors.expiresAt * 60, 'php-owner').get()).toBe(true);
        expect(await Cache.lock(backups.mutexName(), backups.expiresAt * 60, 'php-owner').get()).toBe(true);
        expect(await EventMutex.create(monitors)).toBe(false);

        const { output, exitCode } = await artisan('schedule:clear-cache');
        expect(exitCode).toBe(0);
        expect(output).toContain('Deleting mutex for [php artisan monitors:run]');
        expect(output).toContain('Deleting mutex for [php artisan backups:run-due]');
        expect(await EventMutex.exists(monitors)).toBe(false);
        expect(await EventMutex.create(monitors)).toBe(true);
        await EventMutex.forget(monitors);
    });

    it('says so when there is nothing to delete', async () => {
        const { output } = await artisan('schedule:clear-cache');
        expect(output).toContain('No mutex files were found.');
    });
});
