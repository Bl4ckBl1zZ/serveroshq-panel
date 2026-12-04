/**
 * The JSON payload stored in `jobs.payload` / `failed_jobs.payload`
 * (Illuminate\Queue\Queue::createPayloadArray).
 *
 *   {
 *     "uuid": "...", "displayName": "App\\Jobs\\SendNtfy",
 *     "job": "Illuminate\\Queue\\CallQueuedHandler@call",
 *     "maxTries": 3, "maxExceptions": null, "failOnTimeout": false,
 *     "backoff": "10,60", "timeout": null, "retryUntil": null,
 *     "data": { "class": "App\\Jobs\\SendNtfy", "properties": { "title": "Hi", ... } },
 *     "createdAt": 1767225600
 *   }
 *
 * Laravel puts the PHP-serialised command in `data.command` (and its class in
 * `data.commandName`). This port stores the job's properties as JSON under
 * `data.properties` with the class in `data.class` (serialize.ts), so jobs queued by the
 * PHP app are not readable here and vice versa: drain the queue when switching.
 */
import crypto from 'node:crypto';
import { time } from '@/server/laravel/clock';
import type { Job } from './Job';
import { serializeObject, type SerializedObject } from './serialize';

export interface JobPayload {
    uuid: string;
    displayName: string;
    job: string;
    maxTries: number | null;
    maxExceptions: number | null;
    failOnTimeout: boolean;
    backoff: string | number | null;
    timeout: number | null;
    retryUntil: number | null;
    data: SerializedObject;
    createdAt: number;
    /** ShouldBeUnique jobs: the lock to release once handled. */
    uniqueLock?: { key: string; owner: string | null } | null;
}

export const CALL_QUEUED_HANDLER = 'Illuminate\\Queue\\CallQueuedHandler@call';

function backoffOf(job: Job): string | number | null {
    const b = job.backoff;
    if (b === null || b === undefined) return null;
    return Array.isArray(b) ? b.join(',') : b;
}

export function createPayload(job: Job): JobPayload {
    const data = serializeObject(job);
    return {
        uuid: crypto.randomUUID(),
        displayName: data.class,
        job: CALL_QUEUED_HANDLER,
        maxTries: job.tries ?? null,
        maxExceptions: job.maxExceptions ?? null,
        failOnTimeout: job.failOnTimeout ?? false,
        backoff: backoffOf(job),
        timeout: job.timeout ?? null,
        retryUntil: null,
        data,
        createdAt: time(),
    };
}

/** Seconds until a delay value (Laravel's InteractsWithTime::secondsUntil). */
export function secondsUntil(delay: number | Date | null | undefined, nowMs: number): number {
    if (delay === null || delay === undefined) return 0;
    if (delay instanceof Date) return Math.max(0, Math.round((delay.getTime() - nowMs) / 1000));
    return Math.max(0, Math.floor(delay));
}
