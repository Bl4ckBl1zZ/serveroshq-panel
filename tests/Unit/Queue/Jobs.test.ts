/**
 * The job registry (port/manifest/jobs.json) and the ported jobs.
 */
import { describe, expect, it } from 'vitest';
import { Http } from '@/server/httpClient';
import { setConfig } from '@/server/laravel/config';
import { isJobPorted, jobManifest } from '@/server/jobs';
import { SendNtfy } from '@/server/jobs/SendNtfy';
import { createPayload, Queue } from '@/server/queue';
import { resolvePhpClass } from '@/server/queue/serialize';

describe('the registry', () => {
    it('lists all 23 jobs, and the ported ones load by PHP class', async () => {
        expect(jobManifest).toHaveLength(23);
        expect(await isJobPorted('App\\Jobs\\SyncRailwayServices')).toBe(true);
        expect(await isJobPorted('App\\Jobs\\RefreshRailwayService')).toBe(true);
        expect(await isJobPorted('App\\Jobs\\ImportRailwayTemplate')).toBe(true);
        expect(await isJobPorted('App\\Jobs\\SendNtfy')).toBe(true);
        expect(await isJobPorted('App\\Jobs\\ReadImport')).toBe(true);
        expect(await isJobPorted('App\\Jobs\\NotAJob')).toBe(false);
        expect(await resolvePhpClass('App\\Jobs\\SendNtfy')).toBe(SendNtfy);
    });

    it('resolves the new literal delete separately from the ported delete on a cold worker', async () => {
        const name = 'App\\Jobs\\DeleteLiteralLogLines';
        const cls = await resolvePhpClass(name);
        expect(cls.phpClass).toBe(name);
        expect(cls).not.toBe(await resolvePhpClass('App\\Jobs\\DeleteLogLines'));
    });

    it('keeps each ported job’s tries and backoff from the manifest', () => {
        const entry = jobManifest.find((j) => j.class === 'App\\Jobs\\SendNtfy')!;
        const payload = createPayload(new SendNtfy('t', 'm'));
        expect(payload.maxTries).toBe(entry.tries);
        expect(payload.backoff).toBe('10,60');
        expect(payload.displayName).toBe('App\\Jobs\\SendNtfy');
    });
});

describe('SendNtfy', () => {
    it('posts to the ntfy server with the token, leaving out a missing click URL', async () => {
        Http.fake({ 'ntfy.example.com*': Http.response('', 200) });
        setConfig({ 'services.ntfy': { server: 'https://ntfy.example.com/', topic: 'serveros', token: 'tk_1' } });
        await new SendNtfy('Shop is down', 'Timed out.').handle();
        Http.assertSent(
            (r) =>
                r.url() === 'https://ntfy.example.com' &&
                r.hasHeader('Authorization', 'Bearer tk_1') &&
                JSON.stringify(r.data()) === JSON.stringify({ topic: 'serveros', title: 'Shop is down', message: 'Timed out.', tags: ['bell'] }),
        );
    });

    it('throws on a failed response, so the worker retries', async () => {
        Http.fake({ '*': Http.response('nope', 500) });
        setConfig({ 'services.ntfy': { server: 'https://ntfy.example.com', topic: 'serveros', token: null } });
        await expect(new SendNtfy('a', 'b', 'https://x').handle()).rejects.toThrow();
    });

    it('is queued', async () => {
        Queue.fake();
        await SendNtfy.dispatch('a', 'b');
        Queue.assertPushed(SendNtfy, (job: SendNtfy) => job.title === 'a');
    });
});
