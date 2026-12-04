/**
 * App\Support\DaemonGatewayClient: the requests it sends and each failure, as in PHP.
 */
import { afterEach, describe, expect, test } from 'vitest';
import { ConnectionException, Http, resetHttpFakes } from '@/server/httpClient';
import { resetConfig, setConfig } from '@/server/laravel/config';
import { DaemonGatewayClient, RuntimeException } from '@/server/support/DaemonGatewayClient';
import { FakeGateway, GATEWAY_SECRET, configureGateway } from '@tests/Support/FakeGateway';

const machine = { uid: 'f0e1d2c3-0000-4000-8000-000000000001' };
const command = { actor: 'ada@example.com', confirmed: true, timeout_secs: 900, job: { type: 'deploy', service: 'shop' } };

afterEach(() => {
    resetHttpFakes();
    resetConfig();
});

describe('control()', () => {
    test('posts the control with the secret, JSON and a 5 second timeout', async () => {
        configureGateway({ url: 'http://127.0.0.1:8090/' });
        const options: Record<string, unknown>[] = [];
        Http.fake((_r, o) => {
            options.push(o);
            return Http.response({ ok: true });
        });

        await new DaemonGatewayClient().control(machine, { type: 'reconfigure', mode: 'managed' });

        Http.assertSentCount(1);
        Http.assertSent(
            (r) =>
                r.method() === 'POST' &&
                r.url() === `http://127.0.0.1:8090/machines/${machine.uid}/control` &&
                r.hasHeader('X-Gateway-Secret', GATEWAY_SECRET) &&
                r.hasHeader('Accept', 'application/json') &&
                r.isJson() &&
                r.body() === '{"control":{"type":"reconfigure","mode":"managed"}}',
        );
        expect(options[0].timeout).toBe(5);
    });

    test('404 means the daemon is offline; other failures say the status', async () => {
        configureGateway();
        Http.fake({ '127.0.0.1:8090/machines/a/*': Http.response('', 404), '127.0.0.1:8090/machines/b/*': Http.response({ error: 'x' }, 409) });
        await expect(new DaemonGatewayClient().control({ uid: 'a' }, { type: 'x' })).rejects.toThrow(new RuntimeException('The daemon is offline.'));
        await expect(new DaemonGatewayClient().control({ uid: 'b' }, { type: 'x' })).rejects.toThrow('The gateway turned it down (409).');
    });

    test('an unreachable gateway', async () => {
        configureGateway();
        Http.fake({ '127.0.0.1:8090/*': () => { throw new ConnectionException('Connection refused'); } });
        const error = await new DaemonGatewayClient().control(machine, { type: 'x' }).catch((e) => e);
        expect(error).toBeInstanceOf(RuntimeException);
        expect(error.message).toBe('The daemon gateway is unreachable.');
        expect(error.cause).toBeInstanceOf(ConnectionException);
    });

    test('a failed connection (curl) is unreachable too', async () => {
        configureGateway();
        Http.fake({ '127.0.0.1:8090/*': Http.failedConnection() });
        await expect(new DaemonGatewayClient().control(machine, { type: 'x' })).rejects.toThrow('The daemon gateway is unreachable.');
    });

    test('needs the URL, the secret and a connected machine; commands_enabled is not needed', async () => {
        Http.fake();
        const message = 'Daemon controls are not configured on this panel.';
        configureGateway({ commandsEnabled: false, url: null });
        await expect(new DaemonGatewayClient().control(machine, {})).rejects.toThrow(message);
        configureGateway({ commandsEnabled: false, url: '' });
        await expect(new DaemonGatewayClient().control(machine, {})).rejects.toThrow(message);
        configureGateway({ commandsEnabled: false, secret: null });
        await expect(new DaemonGatewayClient().control(machine, {})).rejects.toThrow(message);
        configureGateway({ commandsEnabled: false });
        await expect(new DaemonGatewayClient().control({ uid: null }, {})).rejects.toThrow(message);
        Http.assertNothingSent();
        await new DaemonGatewayClient().control(machine, {});
        Http.assertSentCount(1);
    });
});

describe('dispatch()', () => {
    test('switches the daemon to managed mode, then queues the command (202)', async () => {
        const gateway = FakeGateway.install();

        await new DaemonGatewayClient().dispatch(machine, 'job-1', command);

        const sent = gateway.requests();
        expect(sent.map((r) => `${r.method()} ${r.url()}`)).toEqual([
            `POST http://127.0.0.1:8090/machines/${machine.uid}/control`,
            `POST http://127.0.0.1:8090/machines/${machine.uid}/commands`,
        ]);
        expect(sent.every((r) => r.header('X-Gateway-Secret')[0] === GATEWAY_SECRET && r.header('Accept')[0] === 'application/json')).toBe(true);
        expect(gateway.controls()).toEqual([{ uid: machine.uid, type: 'reconfigure', mode: 'managed' }]);
        expect(gateway.commands()).toEqual([{ uid: machine.uid, id: 'job-1', command }]);
        expect(sent[1].body()).toBe('{"id":"job-1","command":{"actor":"ada@example.com","confirmed":true,"timeout_secs":900,"job":{"type":"deploy","service":"shop"}}}');
    });

    test('needs daemon commands enabled, the URL and the secret', async () => {
        Http.fake();
        const message = 'Daemon commands are not configured on this panel.';
        for (const config of [{ commandsEnabled: false }, { url: null }, { url: '' }, { secret: null }, { secret: '' }]) {
            configureGateway(config);
            await expect(new DaemonGatewayClient().dispatch(machine, 'j', command)).rejects.toThrow(message);
        }
        configureGateway();
        await expect(new DaemonGatewayClient().dispatch({ uid: null }, 'j', command)).rejects.toThrow('This machine has no connected daemon.');
        Http.assertNothingSent();
    });

    test('the mode switch failing stops it before the command', async () => {
        FakeGateway.install().offline();
        await expect(new DaemonGatewayClient().dispatch(machine, 'j', command)).rejects.toThrow('The daemon is offline. Reconnect it before deploying.');
        Http.assertSentCount(1);

        resetHttpFakes();
        FakeGateway.install().respondWith({ error: 'down' }, 503);
        await expect(new DaemonGatewayClient().dispatch(machine, 'j', command)).rejects.toThrow('The gateway could not enable daemon commands.');
    });

    test('the command must be accepted with exactly 202', async () => {
        const gateway = FakeGateway.install();
        gateway.commandsResponse = Http.response({ queued: true }, 200);
        await expect(new DaemonGatewayClient().dispatch(machine, 'j', command)).rejects.toThrow('The gateway could not queue the deploy job.');
        gateway.commandsResponse = Http.response('', 404);
        await expect(new DaemonGatewayClient().dispatch(machine, 'j', command)).rejects.toThrow('The daemon disconnected before the job could be queued.');
    });

    test('an unreachable gateway', async () => {
        FakeGateway.install().unreachable();
        const error = await new DaemonGatewayClient().dispatch(machine, 'j', command).catch((e) => e);
        expect(error).toBeInstanceOf(RuntimeException);
        expect(error.message).toBe('The daemon gateway is unreachable.');
        expect((error.cause as Error).message).toBe('Connection refused');
    });

    test('config set to null is respected, not replaced by env', async () => {
        process.env.DAEMON_GATEWAY_INTERNAL_URL = 'http://from-env:8090';
        try {
            resetConfig();
            setConfig({ 'daemon.commands_enabled': true, 'daemon.gateway_secret': 's', 'daemon.gateway_internal_url': null });
            Http.fake();
            await expect(new DaemonGatewayClient().dispatch(machine, 'j', command)).rejects.toThrow('Daemon commands are not configured on this panel.');
        } finally {
            delete process.env.DAEMON_GATEWAY_INTERNAL_URL;
        }
    });
});
