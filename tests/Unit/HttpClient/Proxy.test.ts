/**
 * HTTP_PROXY / HTTPS_PROXY / NO_PROXY and the `proxy` option, as Guzzle and curl honour them,
 * against a local proxy that records what it was asked: plain HTTP goes as an absolute URL,
 * HTTPS through a CONNECT tunnel (TLS still checked end to end), and a pinned address stays
 * pinned through the proxy.
 */
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net, { type AddressInfo } from 'node:net';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { CURLOPT_RESOLVE, Http, resetHttpFakes } from '@/server/httpClient';
import { isHostInNoProxy, proxyFor } from '@/server/httpClient/transport';

const fixtures = path.resolve(__dirname, '../../fixtures/daemon/ts-ca');
let origin: http.Server;
let secure: https.Server;
let proxy: http.Server;
let originPort = 0;
let securePort = 0;
let proxyPort = 0;
const asked: { method: string; target: string; auth?: string }[] = [];
const saved = { ...process.env };

beforeAll(async () => {
    origin = http.createServer((req, res) => res.writeHead(200).end(`origin ${req.headers.host} ${req.url}`));
    secure = https.createServer({ cert: fs.readFileSync(path.join(fixtures, 'gateway/gateway.crt')), key: fs.readFileSync(path.join(fixtures, 'gateway/gateway.key')) }, (_req, res) => res.writeHead(200).end('secure'));
    proxy = http.createServer((req, res) => {
        asked.push({ method: req.method ?? '', target: req.url ?? '', auth: req.headers['proxy-authorization'] });
        const url = new URL(req.url ?? '');
        const forward = http.request({ host: url.hostname, port: url.port, path: url.pathname + url.search, method: req.method, headers: req.headers }, (up) => {
            res.writeHead(up.statusCode ?? 502, up.headers);
            up.pipe(res);
        });
        forward.on('error', () => res.writeHead(502).end());
        req.pipe(forward);
    });
    proxy.on('connect', (req, socket, head) => {
        asked.push({ method: 'CONNECT', target: req.url ?? '', auth: req.headers['proxy-authorization'] });
        if (req.headers['proxy-authorization'] === 'Basic ' + Buffer.from('bad:creds').toString('base64')) {
            socket.end('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n');
            return;
        }
        const [host, port] = (req.url ?? '').split(':');
        const up = net.connect(Number(port), host.replace(/^\[|\]$/g, ''), () => {
            socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
            up.write(head);
            up.pipe(socket);
            socket.pipe(up);
        });
        up.on('error', () => socket.destroy());
    });
    for (const s of [origin, secure, proxy]) await new Promise<void>((resolve) => s.listen(0, '127.0.0.1', resolve));
    originPort = (origin.address() as AddressInfo).port;
    securePort = (secure.address() as AddressInfo).port;
    proxyPort = (proxy.address() as AddressInfo).port;
});

afterAll(() => {
    for (const s of [origin, secure, proxy]) s.close();
});

afterEach(() => {
    process.env = { ...saved };
    resetHttpFakes();
    asked.length = 0;
});

function useProxyEnv(extra: Record<string, string> = {}): void {
    for (const k of ['HTTP_PROXY', 'http_proxy', 'HTTPS_PROXY', 'https_proxy', 'ALL_PROXY', 'all_proxy', 'NO_PROXY', 'no_proxy']) delete process.env[k];
    Object.assign(process.env, extra);
}

describe('choosing a proxy', () => {
    test('the environment, by scheme, with NO_PROXY taken out', () => {
        useProxyEnv({ HTTP_PROXY: 'proxy.local:3128', HTTPS_PROXY: 'http://tls-proxy.local:3129', NO_PROXY: 'internal.example, .corp' });
        expect(proxyFor('http', 'api.example.com')).toBe('http://proxy.local:3128');
        expect(proxyFor('https', 'api.example.com')).toBe('http://tls-proxy.local:3129');
        expect(proxyFor('https', 'internal.example')).toBeNull();
        expect(proxyFor('https', 'a.internal.example')).toBeNull();
        expect(proxyFor('https', 'git.corp')).toBeNull();
        expect(proxyFor('https', 'notinternal.example')).toBe('http://tls-proxy.local:3129');
    });

    test('lowercase names and ALL_PROXY work as curl reads them; nothing set is no proxy', () => {
        useProxyEnv({ https_proxy: 'http://lower:1' });
        expect(proxyFor('https', 'x.test')).toBe('http://lower:1');
        expect(proxyFor('http', 'x.test')).toBeNull();
        useProxyEnv({ ALL_PROXY: 'http://all:2' });
        expect(proxyFor('http', 'x.test')).toBe('http://all:2');
        useProxyEnv();
        expect(proxyFor('https', 'x.test')).toBeNull();
    });

    test('the proxy option wins over the environment', () => {
        useProxyEnv({ HTTPS_PROXY: 'http://env:1' });
        expect(proxyFor('https', 'x.test', 'http://option:2')).toBe('http://option:2');
        expect(proxyFor('https', 'x.test', { https: 'http://option:3', no: ['x.test'] })).toBeNull();
        expect(isHostInNoProxy('anything', ['*'])).toBe(true);
    });
});

describe('through a proxy', () => {
    test('plain HTTP asks the proxy for the absolute URL, with proxy credentials', async () => {
        useProxyEnv({ HTTP_PROXY: `http://user:p%40ss@127.0.0.1:${proxyPort}` });
        const response = await Http.get(`http://127.0.0.1:${originPort}/hello?x=1`);
        expect(response.body()).toBe(`origin 127.0.0.1:${originPort} /hello?x=1`);
        expect(asked).toEqual([{ method: 'GET', target: `http://127.0.0.1:${originPort}/hello?x=1`, auth: 'Basic ' + Buffer.from('user:p@ss').toString('base64') }]);
    });

    test('HTTPS goes through a CONNECT tunnel and the certificate is still checked', async () => {
        useProxyEnv({ HTTPS_PROXY: `http://127.0.0.1:${proxyPort}` });
        const pin = { curl: { [CURLOPT_RESOLVE]: [`gateway.serveros.test:${securePort}:127.0.0.1`] } };
        const ok = await Http.withOptions({ ...pin, verify: path.join(fixtures, 'ca.crt') }).get(`https://gateway.serveros.test:${securePort}/`);
        expect(ok.body()).toBe('secure');
        // The pinned address is what the proxy is asked to reach.
        expect(asked).toEqual([{ method: 'CONNECT', target: `127.0.0.1:${securePort}`, auth: undefined }]);
        const untrusted = await Http.withOptions(pin).get(`https://gateway.serveros.test:${securePort}/`).catch((e) => e);
        expect(untrusted.message).toMatch(/^cURL error 60: /);
    });

    test('a refused tunnel is a curl error, and NO_PROXY goes direct', async () => {
        useProxyEnv({ HTTPS_PROXY: `http://bad:creds@127.0.0.1:${proxyPort}` });
        const error = await Http.withoutVerifying().get(`https://127.0.0.1:${securePort}/`).catch((e) => e);
        expect(error.message).toMatch(/^cURL error 56: CONNECT tunnel failed, response 407/);
        useProxyEnv({ HTTPS_PROXY: `http://127.0.0.1:${proxyPort}`, NO_PROXY: '127.0.0.1' });
        asked.length = 0;
        expect((await Http.withoutVerifying().get(`https://127.0.0.1:${securePort}/`)).body()).toBe('secure');
        expect(asked).toEqual([]);
    });
});
