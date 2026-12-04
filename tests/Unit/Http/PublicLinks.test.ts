/**
 * Files behind storage:link's public/storage, served by the proxy as the web server serves them
 * in front of Laravel: through the link only, files only, never outside the target.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { publicLinkResponse } from '@/server/http/publicLinks';
import { setConfig } from '@/server/laravel/config';
import { proxy } from '@/proxy';
import * as route from '@/app/public-file/[[...path]]/route';
import { BASE } from './support';

let dir = '';
const saved = process.env.APP_BASE_PATH;

beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'public-links-'));
    fs.mkdirSync(path.join(dir, 'public'));
    fs.mkdirSync(path.join(dir, 'storage', 'app', 'public', 'icons'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'storage', 'app', 'public', 'icons', '7.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    fs.writeFileSync(path.join(dir, 'storage', 'secret.txt'), 'no');
    process.env.APP_BASE_PATH = dir;
    setConfig({ 'filesystems.links': { [path.join(dir, 'public', 'storage')]: path.join(dir, 'storage', 'app', 'public') } });
});

afterEach(() => {
    if (saved === undefined) delete process.env.APP_BASE_PATH;
    else process.env.APP_BASE_PATH = saved;
    fs.rmSync(dir, { recursive: true, force: true });
});

it('serves nothing until storage:link made the link', () => {
    expect(publicLinkResponse('GET', '/storage/icons/7.png')).toBeNull();
});

it('serves a file through the link, with its type', async () => {
    fs.symlinkSync(path.join(dir, 'storage', 'app', 'public'), path.join(dir, 'public', 'storage'));
    // The proxy hands it to the public-file route handler, which reads it from disk.
    const rewrite = (await proxy(new NextRequest(`${BASE}/storage/icons/7.png`)))!.headers.get('x-middleware-rewrite')!;
    expect(rewrite).toBe(`${BASE}/public-file/storage/icons/7.png`);
    const res = await route.GET(new Request(rewrite));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
    expect(publicLinkResponse('HEAD', '/storage/icons/7.png')?.headers.get('content-length')).toBe('4');
});

it('never reaches outside the target, lists no folders and takes GET only', () => {
    fs.symlinkSync(path.join(dir, 'storage', 'app', 'public'), path.join(dir, 'public', 'storage'));
    expect(publicLinkResponse('GET', '/storage/../../secret.txt')).toBeNull();
    expect(publicLinkResponse('GET', '/storage/%2e%2e/%2e%2e/secret.txt')).toBeNull();
    expect(publicLinkResponse('GET', '/storage/icons')).toBeNull();
    expect(publicLinkResponse('POST', '/storage/icons/7.png')).toBeNull();
    expect(publicLinkResponse('GET', '/other/icons/7.png')).toBeNull();
});
