/**
 * FakeGateway: the config it sets, what it answers, and how it reads back what was sent.
 */
import { afterEach, describe, expect, test } from 'vitest';
import { Http, resetHttpFakes } from '@/server/httpClient';
import { config, resetConfig } from '@/server/laravel/config';
import { DaemonGatewayClient } from '@/server/support/DaemonGatewayClient';
import { FakeGateway, GATEWAY_SECRET, GATEWAY_URL, configureGateway } from './FakeGateway';

afterEach(() => {
    resetHttpFakes();
    resetConfig();
});

const deploy = { actor: 'a@b.c', confirmed: true, timeout_secs: 60, job: { type: 'deploy', commit: 'abc' } };

describe('FakeGateway', () => {
    test('install() sets the three daemon.* values the PHP tests set', () => {
        FakeGateway.install();
        expect([config('daemon.commands_enabled'), config('daemon.gateway_internal_url'), config('daemon.gateway_secret')]).toEqual([true, GATEWAY_URL, GATEWAY_SECRET]);
        configureGateway({ commandsEnabled: false });
        expect(config('daemon.commands_enabled')).toBe(false);
    });

    test('answers 202 {queued: true} and reads back commands, jobs and controls', async () => {
        const gateway = FakeGateway.install();
        const client = new DaemonGatewayClient();
        await client.dispatch({ uid: 'm-1' }, 'job-1', deploy);
        await client.dispatch({ uid: 'm-2' }, 'job-2', { ...deploy, job: { type: 'discover' } });
        await client.control({ uid: 'm-1' }, { type: 'cancel_job', job_id: 'job-1' });

        expect(gateway.commands().map((c) => [c.uid, c.id])).toEqual([['m-1', 'job-1'], ['m-2', 'job-2']]);
        expect(gateway.jobs()).toEqual([{ type: 'deploy', commit: 'abc' }, { type: 'discover' }]);
        expect(gateway.lastJob()).toEqual({ type: 'discover' });
        expect(gateway.lastCommand()?.command.actor).toBe('a@b.c');
        expect(gateway.controls('cancel_job')).toEqual([{ uid: 'm-1', type: 'cancel_job', job_id: 'job-1' }]);
        expect(gateway.controls('reconfigure')).toHaveLength(2);
        expect(gateway.sent((job) => job.type === 'discover')).toBe(true);
        expect(gateway.sent((job) => job.type === 'reboot')).toBe(false);
        expect(Http.recorded().every(([, r]) => r?.status() === 202)).toBe(true);
        Http.assertSent((r) => r.url().endsWith('/commands') && r.data().command.job.type === 'deploy');
    });

    test('offline, respondWith, unreachable and back online', async () => {
        const gateway = FakeGateway.install();
        const client = new DaemonGatewayClient();
        gateway.offline();
        await expect(client.control({ uid: 'm' }, { type: 'x' })).rejects.toThrow('The daemon is offline.');
        gateway.respondWith({ error: 'down' }, 503);
        await expect(client.control({ uid: 'm' }, { type: 'x' })).rejects.toThrow('The gateway turned it down (503).');
        gateway.unreachable();
        await expect(client.control({ uid: 'm' }, { type: 'x' })).rejects.toThrow('The daemon gateway is unreachable.');
        gateway.online();
        await client.control({ uid: 'm' }, { type: 'x' });
        expect(gateway.controls()).toHaveLength(3);
    });

    test('other hosts are not answered by it', async () => {
        FakeGateway.install();
        Http.preventStrayRequests();
        await expect(Http.get('https://api.github.com/')).rejects.toThrow('Attempted request to [https://api.github.com/] without a matching fake.');
    });
});
