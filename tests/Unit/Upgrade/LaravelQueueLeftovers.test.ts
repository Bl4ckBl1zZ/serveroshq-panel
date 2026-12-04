/**
 * Upgrading from the PHP panel: jobs Laravel left in the `jobs` table (real payloads, captured
 * by port/scripts/upgrade-sim.sh) carry a PHP-serialised command this port can't rebuild.
 * The worker fails each one once, at once, into failed_jobs with a reason, and goes on.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { baseDb, db } from '@/server/db';
import { setConfig } from '@/server/laravel/config';
import { time } from '@/server/laravel/clock';
import { Job, Worker } from '@/server/queue';
import { isPhpPayload, PhpQueuedJobException } from '@/server/queue/CallQueuedHandler';

const fixtures = JSON.parse(fs.readFileSync(path.join(__dirname, '../../fixtures/upgrade/laravel-queue-payloads.json'), 'utf8')) as Record<string, { displayName: string; data: unknown }>;

const ran: string[] = [];
class Ping extends Job {
    static override phpClass = 'Tests\\Jobs\\UpgradePing';
    constructor(public label: string) {
        super();
    }
    override handle(): void {
        ran.push(this.label);
    }
}

async function queueLaravel(payload: unknown, attempts = 0): Promise<void> {
    await db()
        .insertInto('jobs' as never)
        .values({ queue: 'default', payload: JSON.stringify(payload), attempts, reserved_at: null, available_at: time(), created_at: time() } as never)
        .execute();
}

describe('jobs the PHP panel left in the queue', () => {
    it('tells a Laravel payload from one of ours', () => {
        expect(isPhpPayload(fixtures.send_ntfy.data)).toBe(true);
        expect(isPhpPayload(fixtures.queued_mailable.data)).toBe(true);
        expect(isPhpPayload({ class: 'App\\Jobs\\SendNtfy', properties: {} })).toBe(false);
        expect(isPhpPayload(null)).toBe(false);
    });

    it('fails each one once into failed_jobs with the reason, and keeps working', async () => {
        setConfig({ 'queue.default': 'database' });
        ran.length = 0;
        await queueLaravel(fixtures.send_ntfy, 1); // a worker had it when PHP stopped
        await queueLaravel(fixtures.queued_mailable);
        await Ping.dispatch('after the upgrade');

        const worker = new Worker();
        while (await worker.runNextJob('database', 'default', { maxTries: 3, backoff: 0 }));

        expect(await db().selectFrom('jobs' as never).selectAll().execute()).toHaveLength(0);
        const failed = (await baseDb().selectFrom('failed_jobs').selectAll().orderBy('id').execute()) as { queue: string; payload: string; exception: string }[];
        expect(failed).toHaveLength(2);
        expect(failed.map((f) => JSON.parse(f.payload).displayName)).toEqual(['App\\Jobs\\SendNtfy', 'App\\Mail\\StatusSubscribeConfirm']);
        expect(failed[0].exception).toContain("App\\Jobs\\SendNtfy was queued by the PHP panel before the upgrade and can't run on this version.");
        expect(failed[1].exception).toContain('App\\Mail\\StatusSubscribeConfirm was queued by the PHP panel');
        expect(failed[0].exception).not.toContain('Class "undefined"');
        // The payload is kept as PHP wrote it.
        expect(JSON.parse(failed[0].payload).data.command).toBe((fixtures.send_ntfy.data as { command: string }).command);
        expect(ran).toEqual(['after the upgrade']);
    });

    it('is not retried, whatever its tries', async () => {
        setConfig({ 'queue.default': 'database' });
        await queueLaravel(fixtures.send_ntfy); // maxTries 3, backoff "10,60" in the payload
        const worker = new Worker();
        expect(await worker.runNextJob('database', 'default', { maxTries: 3, backoff: 0 })).toBe(true);
        expect(await db().selectFrom('jobs' as never).selectAll().execute()).toHaveLength(0);
        expect(await baseDb().selectFrom('failed_jobs').selectAll().execute()).toHaveLength(1);
        expect(new PhpQueuedJobException('App\\Jobs\\SendNtfy').message).not.toMatch(/—/);
    });
});
