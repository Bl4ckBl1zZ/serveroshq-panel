/**
 * sentry-laravel's wiring in the port (support/Sentry/SentryReporter.ts): with a DSN, report()
 * and the kernel's unhandled 500s reach Sentry, cleaned by Scrub; without one nothing loads.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import zlib from 'node:zlib';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { HttpException, ThrottleRequestsException } from '@/server/http/responses';
import { report } from '@/server/log';
import { captureUnhandled, resetSentry, sentryOptions, startSentry } from '@/server/support/Sentry/SentryReporter';
import { config, testRoute, get } from '@tests/harness';

let server: http.Server;
let port = 0;
const envelopes: string[] = [];

beforeAll(async () => {
    server = http.createServer((req, res) => {
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
            const body = Buffer.concat(chunks);
            envelopes.push((req.headers['content-encoding'] === 'gzip' ? zlib.gunzipSync(body) : body).toString('utf8'));
            res.writeHead(200, { 'content-type': 'application/json' }).end('{}');
        });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
});

afterEach(() => {
    resetSentry();
    envelopes.length = 0;
});

afterAll(async () => {
    const Sentry = await import('@sentry/node');
    await Sentry.close(500);
    await new Promise<void>((resolve) => server.close(() => resolve()));
});

async function flushed(): Promise<string> {
    const Sentry = await import('@sentry/node');
    await Sentry.flush(2000);
    return envelopes.join('\n');
}

describe('Sentry on the server', () => {
    it('stays off without a DSN', async () => {
        config({ 'sentry.dsn': null });
        expect(sentryOptions()).toBeNull();
        expect(await startSentry()).toBeNull();
    });

    it('sends reported and unhandled errors, scrubbed', async () => {
        config({ 'sentry.dsn': `http://publickey@127.0.0.1:${port}/42`, 'sentry.release': 'abc1234', 'sentry.environment': 'testing' });
        expect(await startSentry()).not.toBeNull();

        // Built at runtime, so the stack frames' source lines don't carry them.
        const secret = ['hun', 'ter2'].join('');
        const email = ['ada', 'example.com'].join('@');
        report(new Error(`Login failed for ${email} with password=${secret}`));
        let sent = await flushed();
        expect(sent).toContain('Login failed for [email] with password=[filtered]');
        expect(sent).not.toContain(secret);
        expect(sent).not.toContain(email);
        expect(sent).toContain('"release":"abc1234"');
        expect(sent).toContain('"environment":"testing"');

        envelopes.length = 0;
        const token = ['s3', 'cret'].join('');
        testRoute('get', 'test/sentry-boom', () => {
            throw new Error(`Boom with token=${token}`);
        });
        (await get('/test/sentry-boom')).assertStatus(500);
        sent = await flushed();
        expect(sent).toContain('Boom with token=[filtered]');
        expect(sent).not.toContain(token);

        envelopes.length = 0;
        captureUnhandled(new Error('direct'));
        expect(await flushed()).toContain('direct');

        // Laravel's handler never reports HTTP errors, validation and the like.
        envelopes.length = 0;
        report(new ThrottleRequestsException());
        report(new HttpException(404, 'Not Found'));
        expect(await flushed()).not.toContain('"type":"event"');
    });
});
