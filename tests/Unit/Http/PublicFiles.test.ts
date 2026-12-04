/**
 * Files in public/, served by the proxy as Caddy's file server served them in front of Laravel,
 * including files written after the server started (daemon releases), which Next itself only
 * serves when they were there at build time: the type, Caddy's ETag, Last-Modified, ranges and
 * conditional requests, and nothing outside public/.
 */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CONTENT_LENGTH_HEADER, patchServerResponse } from '@/contentLength';
import { caddyEtag, publicFileResponse } from '@/server/http/publicLinks';
import { setConfig } from '@/server/laravel/config';
import { proxy } from '@/proxy';
import * as route from '@/app/public-file/[[...path]]/route';
import { BASE } from './support';

let dir = '';
const saved = process.env.APP_BASE_PATH;
const binary = Buffer.from(Array.from({ length: 2000 }, (_, i) => i % 256));

beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'public-files-'));
    fs.mkdirSync(path.join(dir, 'public'));
    fs.writeFileSync(path.join(dir, 'secret.txt'), 'no');
    process.env.APP_BASE_PATH = dir;
    setConfig({ 'daemon.releases_path': path.join(dir, 'public', 'releases', 'daemon'), 'filesystems.links': {} });
});

afterEach(() => {
    if (saved === undefined) delete process.env.APP_BASE_PATH;
    else process.env.APP_BASE_PATH = saved;
    fs.rmSync(dir, { recursive: true, force: true });
});

/** Write a release file the way DaemonRelease does, while the "server" runs. */
function writeRelease(rel: string, body: Buffer | string): string {
    const file = path.join(dir, 'public', 'releases', 'daemon', rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body);
    return file;
}

/** A request through the proxy, which rewrites it to the public-file route handler, then that handler. */
async function get(url: string, headers: Record<string, string> = {}, method: 'GET' | 'HEAD' = 'GET'): Promise<Response | null> {
    const res = (await proxy(new NextRequest(`${BASE}${url}`, { method, headers })))!;
    const target = res.headers.get('x-middleware-rewrite');
    if (!target?.startsWith(`${BASE}/public-file/`)) return null;
    return route[method](new Request(target, { method, headers }));
}

describe('a file written after start', () => {
    it('is served at its URL with Caddy’s headers', async () => {
        expect(await get('/releases/daemon/stable/VERSION')).toBeNull();
        const file = writeRelease('v1.2.3/serverosd-v1.2.3-linux-amd64', binary);
        writeRelease('stable/VERSION', 'v1.2.3\n');
        writeRelease('v1.2.3/SHA256SUMS', 'abc  serverosd-v1.2.3-linux-amd64\n');
        writeRelease('v1.2.3/serverosd.tar.gz', Buffer.from([0x1f, 0x8b, 0x08, 0, 0, 0]));

        const res = (await get('/releases/daemon/v1.2.3/serverosd-v1.2.3-linux-amd64'))!;
        expect(res.status).toBe(200);
        expect(res.headers.get('content-type')).toBe('application/octet-stream');
        expect(res.headers.get('content-length')).toBe('2000');
        expect(res.headers.get(CONTENT_LENGTH_HEADER)).toBe('2000');
        expect(res.headers.get('accept-ranges')).toBe('bytes');
        expect(res.headers.get('cache-control')).toBeNull();
        const stat = fs.statSync(file);
        expect(res.headers.get('etag')).toBe(`"${Math.floor(stat.mtimeMs / 1000).toString(36)}${(2000).toString(36)}"`);
        expect(res.headers.get('etag')).toBe(caddyEtag(stat));
        expect(res.headers.get('last-modified')).toBe(new Date(Math.floor(stat.mtimeMs / 1000) * 1000).toUTCString());
        expect(Buffer.from(await res.arrayBuffer()).equals(binary)).toBe(true);

        expect((await get('/releases/daemon/stable/VERSION'))!.headers.get('content-type')).toBe('text/plain; charset=utf-8');
        expect(await (await get('/releases/daemon/stable/VERSION'))!.text()).toBe('v1.2.3\n');
        expect((await get('/releases/daemon/v1.2.3/SHA256SUMS'))!.headers.get('content-type')).toBe('text/plain; charset=utf-8');
        expect((await get('/releases/daemon/v1.2.3/serverosd.tar.gz'))!.headers.get('content-type')).toBe('application/gzip');

        const head = (await get('/releases/daemon/v1.2.3/serverosd-v1.2.3-linux-amd64', {}, 'HEAD'))!;
        expect(head.status).toBe(200);
        expect(head.headers.get('content-length')).toBe('2000');
        expect(await head.text()).toBe('');
    });

    it('answers byte ranges, If-Range and conditional requests', async () => {
        writeRelease('v1/serverosd', binary);
        const url = '/releases/daemon/v1/serverosd';
        const etag = (await get(url))!.headers.get('etag')!;

        const part = (await get(url, { range: 'bytes=10-19' }))!;
        expect(part.status).toBe(206);
        expect(part.headers.get('content-range')).toBe('bytes 10-19/2000');
        expect(part.headers.get('content-length')).toBe('10');
        expect(part.headers.get(CONTENT_LENGTH_HEADER)).toBe('10');
        expect(Buffer.from(await part.arrayBuffer()).equals(binary.subarray(10, 20))).toBe(true);

        const open = (await get(url, { range: 'bytes=1990-' }))!;
        expect(open.headers.get('content-range')).toBe('bytes 1990-1999/2000');
        const suffix = (await get(url, { range: 'bytes=-5' }))!;
        expect(Buffer.from(await suffix.arrayBuffer()).equals(binary.subarray(1995))).toBe(true);

        const out = (await get(url, { range: 'bytes=5000-' }))!;
        expect(out.status).toBe(416);
        expect(out.headers.get('content-range')).toBe('bytes */2000');

        // A resumed download of a file that changed gets the whole new file.
        expect((await get(url, { range: 'bytes=0-9', 'if-range': etag }))!.status).toBe(206);
        expect((await get(url, { range: 'bytes=0-9', 'if-range': '"old"' }))!.status).toBe(200);

        const cached = (await get(url, { 'if-none-match': etag }))!;
        expect(cached.status).toBe(304);
        expect(cached.headers.get('etag')).toBe(etag);
        expect((await get(url, { 'if-modified-since': new Date(Date.now() + 60_000).toUTCString() }))!.status).toBe(304);
        expect((await get(url, { 'if-none-match': '"other"' }))!.status).toBe(200);
    });

    it('stays inside public/, lists no folders and takes GET and HEAD only', async () => {
        writeRelease('v1/serverosd', binary);
        expect(publicFileResponse('GET', '/../secret.txt')).toBeNull();
        expect(publicFileResponse('GET', '/%2e%2e/secret.txt')).toBeNull();
        expect(publicFileResponse('GET', '/releases/daemon/v1')).toBeNull();
        expect(publicFileResponse('GET', '/')).toBeNull();
        expect(publicFileResponse('POST', '/releases/daemon/v1/serverosd')).toBeNull();
        fs.symlinkSync(path.join(dir, 'secret.txt'), path.join(dir, 'public', 'leak.txt'));
        expect(publicFileResponse('GET', '/leak.txt')).toBeNull();
    });
});

describe('writes', () => {
    it('never go to the public-file route, even when public/ has a file at that path', async () => {
        // A form save (the machine settings autosave is a PATCH) on a path that is also a file.
        fs.mkdirSync(path.join(dir, 'public', 'acme', 'machines'), { recursive: true });
        fs.writeFileSync(path.join(dir, 'public', 'acme', 'machines', '5'), 'a file');
        for (const method of ['PATCH', 'POST', 'PUT', 'DELETE']) {
            const res = (await proxy(new NextRequest(`${BASE}/acme/machines/5`, { method, body: method === 'DELETE' ? undefined : '{"name":"dev-renamed"}', headers: { 'content-type': 'application/json', 'x-inertia': 'true' } })))!;
            expect(res.headers.get('x-middleware-rewrite') ?? '').not.toContain('/public-file/');
        }
        expect(publicFileResponse('PATCH', '/acme/machines/5')).toBeNull();
    });
});

describe('Content-Length', () => {
    it('goes out on the wire from the header Next lets through, instead of chunks', async () => {
        patchServerResponse(http.ServerResponse);
        // What Next's sendResponse does: copy headers (not content-length), then write the body in chunks.
        const server = http.createServer((req, res) => {
            res.appendHeader(CONTENT_LENGTH_HEADER, '6');
            res.appendHeader('content-type', 'text/plain');
            if (req.method === 'HEAD') return res.end();
            res.write('abc');
            res.end('def');
        });
        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
        const { port } = server.address() as { port: number };
        try {
            const res = await fetch(`http://127.0.0.1:${port}/`);
            expect(res.headers.get('content-length')).toBe('6');
            expect(res.headers.get('transfer-encoding')).toBeNull();
            expect(res.headers.get(CONTENT_LENGTH_HEADER)).toBeNull();
            expect(await res.text()).toBe('abcdef');
            const head = await fetch(`http://127.0.0.1:${port}/`, { method: 'HEAD' });
            expect(head.headers.get('content-length')).toBe('6');
        } finally {
            await new Promise((resolve) => server.close(resolve));
        }
    });

    it('leaves every other response as it was (a redirect after a save, a streamed page)', async () => {
        patchServerResponse(http.ServerResponse);
        const server = http.createServer((req, res) => {
            if (req.url === '/saved') {
                res.writeHead(303, { location: '/acme/machines/5/settings' });
                return res.end();
            }
            res.setHeader('content-type', 'text/html');
            res.write('<p>');
            res.end('page</p>');
        });
        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
        const { port } = server.address() as { port: number };
        try {
            const saved = await fetch(`http://127.0.0.1:${port}/saved`, { method: 'PATCH', body: 'name=dev-renamed', redirect: 'manual' });
            expect(saved.status).toBe(303);
            expect(saved.headers.get('location')).toBe('/acme/machines/5/settings');
            const page = await fetch(`http://127.0.0.1:${port}/page`);
            expect(page.headers.get('transfer-encoding')).toBe('chunked');
            expect(page.headers.get('content-length')).toBeNull();
            expect(await page.text()).toBe('<p>page</p>');
        } finally {
            await new Promise((resolve) => server.close(resolve));
        }
    });
});
