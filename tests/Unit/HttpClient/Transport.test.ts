/**
 * The real network handler, against local servers: curl-style errors (app code matches
 * the codes), timeouts, address pinning (CURLOPT_RESOLVE), TLS verify / CA bundle /
 * fingerprint pins, gzip, progress caps, streaming, sinks and redirects.
 */
import { X509Certificate, createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { CURLOPT_RESOLVE, ConnectionException, Http, resetHttpFakes } from '@/server/httpClient';

const fixtures = path.resolve(__dirname, '../../fixtures/daemon/ts-ca');
let server: http.Server;
let tls: https.Server;
let port = 0;
let tlsPort = 0;
const seen: { method: string; url: string; headers: http.IncomingHttpHeaders; body: string }[] = [];

beforeAll(async () => {
    server = http.createServer((req, res) => {
        let body = '';
        req.on('data', (c) => (body += c));
        req.on('end', () => {
            seen.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers, body });
            const url = new URL(req.url ?? '/', 'http://x');
            switch (url.pathname) {
                case '/json':
                    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: true, method: req.method, body }));
                    return;
                case '/slow':
                    setTimeout(() => res.writeHead(200).end('late'), 3000);
                    return;
                case '/gzip':
                    res.writeHead(200, { 'Content-Encoding': 'gzip', 'Content-Type': 'text/plain' }).end(zlib.gzipSync('hello gzip'));
                    return;
                case '/big':
                    res.writeHead(200, { 'Content-Length': String(1024 * 1024) }).end(Buffer.alloc(1024 * 1024, 97));
                    return;
                case '/redirect':
                    res.writeHead(302, { Location: url.searchParams.get('to') ?? '/json' }).end();
                    return;
                default:
                    res.writeHead(404).end('missing');
            }
        });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;

    tls = https.createServer({ cert: fs.readFileSync(path.join(fixtures, 'gateway/gateway.crt')), key: fs.readFileSync(path.join(fixtures, 'gateway/gateway.key')) }, (_req, res) => {
        res.writeHead(200).end('secure');
    });
    await new Promise<void>((resolve) => tls.listen(0, '127.0.0.1', resolve));
    tlsPort = (tls.address() as AddressInfo).port;
});

afterAll(() => {
    server.close();
    tls.close();
});

afterEach(() => {
    resetHttpFakes();
    seen.length = 0;
});

describe('plain HTTP', () => {
    test('sends the request Guzzle would and reads the response', async () => {
        const response = await Http.withHeaders({ 'X-A': ['one', 'two'] }).post(`http://127.0.0.1:${port}/json?q=1`, { a: 'b' });
        expect(response.json()).toEqual({ ok: true, method: 'POST', body: '{"a":"b"}' });
        expect(seen[0].url).toBe('/json?q=1');
        expect(seen[0].headers['user-agent']).toBe('GuzzleHttp/8');
        expect(seen[0].headers['content-type']).toBe('application/json');
        expect(seen[0].headers['x-a']).toBe('one, two');
        expect(seen[0].headers.host).toBe(`127.0.0.1:${port}`);
    });

    test('a refused connection is cURL error 7', async () => {
        const free = http.createServer();
        await new Promise<void>((r) => free.listen(0, '127.0.0.1', r));
        const freePort = (free.address() as AddressInfo).port;
        await new Promise((r) => free.close(r));
        const error = await Http.get(`http://127.0.0.1:${freePort}/`).catch((e) => e);
        expect(error).toBeInstanceOf(ConnectionException);
        expect(error.message).toMatch(new RegExp(`^cURL error 7: Failed to connect to 127\\.0\\.0\\.1 port ${freePort} after \\d+ ms: Couldn't connect to server \\(see https://curl\\.haxx\\.se/libcurl/c/libcurl-errors\\.html\\) for http://127\\.0\\.0\\.1:${freePort}/$`));
        expect(Http.recorded()).toEqual([]);
    });

    test('the timeout is cURL error 28', async () => {
        const error = await Http.timeout(0.3).get(`http://127.0.0.1:${port}/slow`).catch((e) => e);
        expect(error).toBeInstanceOf(ConnectionException);
        expect(error.message).toMatch(/^cURL error 28: Operation timed out after \d+ milliseconds with 0 bytes received/);
    });

    test('gzip bodies are decoded, the encoding moved aside like Guzzle', async () => {
        const response = await Http.get(`http://127.0.0.1:${port}/gzip`);
        expect(response.body()).toBe('hello gzip');
        expect(response.header('Content-Encoding')).toBe('');
        expect(response.header('x-encoded-content-encoding')).toBe('gzip');
        expect(seen[0].headers['accept-encoding']).toBe('deflate, gzip, br');
    });

    test('a progress callback that throws stops the download with its own error', async () => {
        const error = await Http.withOptions({
            progress: (total: number, downloaded: number) => {
                if (total > 1000 || downloaded > 1000) throw new Error('Too large');
            },
        }).get(`http://127.0.0.1:${port}/big`).catch((e) => e);
        expect(error).toBeInstanceOf(Error);
        expect(error.message).toBe('Too large');
    });

    test('stream: true hands back the body as a stream; sink writes it to a file', async () => {
        const streamed = await Http.withOptions({ stream: true }).get(`http://127.0.0.1:${port}/json`);
        expect(() => streamed.body()).toThrow();
        await streamed.buffer();
        expect(streamed.json('ok')).toBe(true);

        const file = path.join(os.tmpdir(), `sink-${process.pid}.txt`);
        await Http.sink(file).get(`http://127.0.0.1:${port}/gzip`);
        expect(fs.readFileSync(file, 'utf8')).toBe('hello gzip');
        fs.rmSync(file);
    });

    test('redirects are followed (POST becomes GET) and Authorization is dropped across hosts', async () => {
        const response = await Http.withToken('secret').post(`http://127.0.0.1:${port}/redirect?to=${encodeURIComponent(`http://localhost:${port}/json`)}`, { a: 1 });
        expect(response.json('method')).toBe('GET');
        expect(response.effectiveUri()).toBe(`http://localhost:${port}/json`);
        expect(seen[0].headers.authorization).toBe('Bearer secret');
        expect(seen[1].headers.authorization).toBeUndefined();
        expect(seen[1].body).toBe('');
    });

    test('CURLOPT_RESOLVE pins a host to an address', async () => {
        const response = await Http.withOptions({ curl: { [CURLOPT_RESOLVE]: [`pinned.invalid:${port}:127.0.0.1`] } }).get(`http://pinned.invalid:${port}/json`);
        expect(response.json('ok')).toBe(true);
        expect(seen[0].headers.host).toBe(`pinned.invalid:${port}`);
    });

    // On Linux this address fails at once, as IPv6 does on a server without it. Vitest fails on the error nobody caught.
    test.each(['http', 'https'])('a pinned address that fails at once is an ordinary failed request (%s)', async (scheme) => {
        const pinned = { curl: { [CURLOPT_RESOLVE]: ['pinned.invalid:8443:255.255.255.255'] } };
        await expect(Http.withOptions(pinned).get(`${scheme}://pinned.invalid:8443/`)).rejects.toBeInstanceOf(ConnectionException);
        await new Promise((resolve) => setTimeout(resolve, 20));
    });
});

describe('TLS', () => {
    const pin = { curl: { [CURLOPT_RESOLVE]: [] as string[] } };
    const url = () => `https://gateway.serveros.test:${tlsPort}/`;
    const resolve = () => ({ ...pin, curl: { [CURLOPT_RESOLVE]: [`gateway.serveros.test:${tlsPort}:127.0.0.1`] } });

    test('an untrusted certificate is cURL error 60', async () => {
        const error = await Http.withOptions(resolve()).get(url()).catch((e) => e);
        expect(error).toBeInstanceOf(ConnectionException);
        expect(error.message).toMatch(/^cURL error 60: SSL certificate problem: (unable to get local issuer certificate|self-signed certificate)/);
    });

    test('verify: a CA bundle path trusts it; verify: false skips the check', async () => {
        expect((await Http.withOptions({ ...resolve(), verify: path.join(fixtures, 'ca.crt') }).get(url())).body()).toBe('secure');
        expect((await Http.withoutVerifying().withOptions(resolve()).get(url())).body()).toBe('secure');
    });

    test('the wrong host name is cURL error 60 (no alternative subject name)', async () => {
        const error = await Http.withOptions({ curl: { [CURLOPT_RESOLVE]: [`other.serveros.test:${tlsPort}:127.0.0.1`] }, verify: path.join(fixtures, 'ca.crt') })
            .get(`https://other.serveros.test:${tlsPort}/`).catch((e) => e);
        expect(error.message).toMatch(/^cURL error 60: SSL: no alternative certificate subject name matches target host name 'other\.serveros\.test'/);
    });

    test('a pinned sha256 fingerprint is checked instead of the chain', async () => {
        const der = new X509Certificate(fs.readFileSync(path.join(fixtures, 'gateway/gateway.crt'))).raw;
        const fingerprint = createHash('sha256').update(der).digest('hex');
        const ok = await Http.withOptions({ verify: false, stream_context: { ssl: { peer_fingerprint: { sha256: fingerprint } } } }).get(`https://127.0.0.1:${tlsPort}/`);
        expect(ok.body()).toBe('secure');
        const error = await Http.withOptions({ verify: false, stream_context: { ssl: { peer_fingerprint: { sha256: '00'.repeat(32) } } } }).get(`https://127.0.0.1:${tlsPort}/`).catch((e) => e);
        expect(error).toBeInstanceOf(ConnectionException);
        expect(error.message).toBe('Error creating resource: [message] fopen(): peer_fingerprint match failure; [file] StreamHandler.php');
    });
});
