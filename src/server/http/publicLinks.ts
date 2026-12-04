/**
 * The files in public/, served by the proxy as Caddy's file server served them in front of
 * Laravel (`root * /app/public` + `php_server`: an existing file wins over the app). Next.js
 * only serves public/ as it was at build time, so files written while the panel runs (daemon
 * releases in public/releases/daemon, uploads behind storage:link's public/storage) would 404.
 *
 *   const res = publicFileResponse('GET', '/releases/daemon/stable/VERSION', request.headers);   // a Response, or null
 *
 * Like Caddy: files only (no directory listings), never outside public/ or a link's target,
 * GET/HEAD only; the type by extension, else sniffed; ETag (Caddy's mtime+size), Last-Modified,
 * Accept-Ranges, a single byte range (206/416), If-None-Match / If-Modified-Since (304),
 * If-Range, and no Cache-Control (Caddy sends none). A request with several ranges gets the
 * whole file (200), which RFC 9110 allows. Compression stays with Caddy (`encode zstd gzip`).
 * Content-Length goes out through src/contentLength.ts, since Next drops the header itself.
 *
 * Behind a public link (config('filesystems.links'): by default public/storage ->
 * storage/app/public, where uploaded icons and logos live) only through a link that exists
 * (run storage:link), as the web server follows it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { CONTENT_LENGTH_HEADER } from '@/contentLength';
import { config } from '@/server/laravel/config';
import { publicPath } from '@/server/laravel/paths';

/** Where proxy.ts rewrites a request for a file in public/ (src/app/public-file/[[...path]]/route.ts). */
export const PUBLIC_FILE_PREFIX = '/public-file';

const TYPES: Record<string, string> = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.avif': 'image/avif',
    '.svg': 'image/svg+xml',
    '.ico': 'image/vnd.microsoft.icon',
    '.css': 'text/css; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.json': 'application/json',
    '.txt': 'text/plain; charset=utf-8',
    '.pdf': 'application/pdf',
    '.woff2': 'font/woff2',
    '.woff': 'font/woff',
    '.mp4': 'video/mp4',
    '.webm': 'video/webm',
    '.html': 'text/html; charset=utf-8',
    '.htm': 'text/html; charset=utf-8',
    '.xml': 'text/xml; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.wasm': 'application/wasm',
    '.sh': 'application/x-sh',
    '.gz': 'application/gzip',
    '.tgz': 'application/gzip',
    '.zip': 'application/zip',
    '.tar': 'application/x-tar',
    '.zst': 'application/zstd',
    '.asc': 'application/pgp-signature',
    '.sig': 'application/pgp-signature',
    '.csv': 'text/csv; charset=utf-8',
    '.md': 'text/markdown; charset=utf-8',
    '.webmanifest': 'application/manifest+json',
};

/** The file a URL path names through one of the public links, or null. */
export function publicLinkFile(pathname: string): string | null {
    let decoded: string;
    try {
        decoded = decodeURIComponent(pathname);
    } catch {
        return null;
    }
    if (decoded.includes('\0')) return null;
    const root = publicPath();
    const links = (config<Record<string, string> | undefined>('filesystems.links') ?? {}) as Record<string, string>;
    for (const link of Object.keys(links)) {
        const rel = path.relative(root, link);
        if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) continue;
        const prefix = '/' + rel.split(path.sep).join('/') + '/';
        if (!decoded.startsWith(prefix)) continue;
        try {
            // Through the link, as the web server follows it; nothing outside its target.
            const target = fs.realpathSync(link);
            const file = fs.realpathSync(path.join(link, decoded.slice(prefix.length)));
            if (file !== target && !file.startsWith(target + path.sep)) return null;
            return fs.statSync(file).isFile() ? file : null;
        } catch {
            return null;
        }
    }
    return null;
}

/** A file in public/ itself (not through a link), or null. Never outside public/. */
export function publicDirFile(pathname: string): string | null {
    let decoded: string;
    try {
        decoded = decodeURIComponent(pathname);
    } catch {
        return null;
    }
    if (decoded === '/' || decoded.includes('\0') || !decoded.startsWith('/')) return null;
    try {
        const root = fs.realpathSync(publicPath());
        const file = fs.realpathSync(path.join(root, decoded));
        if (!file.startsWith(root + path.sep)) return null;
        return fs.statSync(file).isFile() ? file : null;
    } catch {
        return null;
    }
}

/** The web server's answer for a file behind a public link, or null when there is none. */
export function publicLinkResponse(method: string, pathname: string, requestHeaders?: Headers): Response | null {
    if (method !== 'GET' && method !== 'HEAD') return null;
    const file = publicLinkFile(pathname);
    return file ? fileResponse(method, file, requestHeaders ?? new Headers()) : null;
}

/** The file a GET or HEAD request names in public/ (a public link's files too), or null. */
export function publicFile(method: string, pathname: string): string | null {
    if (method !== 'GET' && method !== 'HEAD') return null;
    return publicLinkFile(pathname) ?? publicDirFile(pathname);
}

/** The web server's answer for any file in public/ (a public link's files too), or null. */
export function publicFileResponse(method: string, pathname: string, requestHeaders?: Headers): Response | null {
    const file = publicFile(method, pathname);
    return file ? fileResponse(method, file, requestHeaders ?? new Headers()) : null;
}

/** Caddy's file_server ETag: `"` + mtime (unix seconds, base 36) + size (base 36) + `"`. */
export function caddyEtag(stat: fs.Stats): string {
    const mtime = Math.floor(stat.mtimeMs / 1000);
    if (mtime === 0 || mtime === 1) return '';
    return `"${mtime.toString(36)}${stat.size.toString(36)}"`;
}

/** Go's http.DetectContentType for the files a panel serves: gzip, zip, PDF, text, else bytes. */
function sniff(file: string): string {
    const buf = Buffer.alloc(512);
    let n = 0;
    const fd = fs.openSync(file, 'r');
    try {
        n = fs.readSync(fd, buf, 0, 512, 0);
    } finally {
        fs.closeSync(fd);
    }
    const head = buf.subarray(0, n);
    if (head[0] === 0x1f && head[1] === 0x8b && head[2] === 0x08) return 'application/x-gzip';
    if (head.subarray(0, 4).equals(Buffer.from('PK\x03\x04', 'latin1'))) return 'application/zip';
    if (head.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
    const binary = head.some((b) => b <= 0x08 || b === 0x0b || (b >= 0x0e && b <= 0x1a) || (b >= 0x1c && b <= 0x1f));
    return binary ? 'application/octet-stream' : 'text/plain; charset=utf-8';
}

function contentType(file: string): string {
    return TYPES[path.extname(file).toLowerCase()] ?? sniff(file);
}

/** Whether If-None-Match lists the ETag (weak comparison, as Go's ServeContent does). */
function etagMatches(header: string, etag: string): boolean {
    if (etag === '') return false;
    if (header.trim() === '*') return true;
    const bare = (t: string) => t.trim().replace(/^W\//, '');
    return header.split(',').some((t) => bare(t) === bare(etag));
}

function notModifiedSince(header: string | null, mtimeMs: number): boolean {
    if (!header) return false;
    const since = Date.parse(header);
    return !Number.isNaN(since) && Math.floor(mtimeMs / 1000) * 1000 <= since;
}

/** One `bytes=` range of a file of `size` bytes: [start, end] inclusive, 'unsatisfiable', or null (serve it all). */
function byteRange(header: string, size: number): [number, number] | 'unsatisfiable' | null {
    const m = /^bytes=(.*)$/.exec(header.trim());
    if (!m) return null;
    const specs = m[1].split(',').map((r) => r.trim());
    if (specs.length !== 1) return null;
    const r = /^(\d*)-(\d*)$/.exec(specs[0]);
    if (!r || (r[1] === '' && r[2] === '')) return null;
    if (r[1] === '') {
        const suffix = Number(r[2]);
        if (suffix === 0) return 'unsatisfiable';
        return [Math.max(0, size - suffix), size - 1];
    }
    const start = Number(r[1]);
    const end = r[2] === '' ? size - 1 : Math.min(Number(r[2]), size - 1);
    if (start >= size || end < start) return 'unsatisfiable';
    return [start, end];
}

function stream(file: string, start?: number, end?: number): ReadableStream<Uint8Array> {
    return Readable.toWeb(fs.createReadStream(file, start === undefined ? {} : { start, end })) as unknown as ReadableStream<Uint8Array>;
}

/** http.ServeContent's answer for one file, as Caddy's file_server gives it. */
function fileResponse(method: string, file: string, req: Headers): Response {
    const stat = fs.statSync(file);
    const etag = caddyEtag(stat);
    const headers: Record<string, string> = {
        'content-type': contentType(file),
        'last-modified': new Date(Math.floor(stat.mtimeMs / 1000) * 1000).toUTCString(),
        'accept-ranges': 'bytes',
        'x-content-type-options': 'nosniff',
    };
    if (etag) headers.etag = etag;
    const ifNoneMatch = req.get('if-none-match');
    if (ifNoneMatch !== null ? etagMatches(ifNoneMatch, etag) : notModifiedSince(req.get('if-modified-since'), stat.mtimeMs)) {
        delete headers['content-type'];
        return new Response(null, { status: 304, headers });
    }
    let range = req.get('range') ? byteRange(req.get('range')!, stat.size) : null;
    // If-Range: the range only while the file is the one the client has.
    const ifRange = req.get('if-range');
    if (range !== null && ifRange !== null) {
        const same = ifRange.startsWith('"') || ifRange.startsWith('W/') ? etag !== '' && ifRange === etag : notModifiedSince(ifRange, stat.mtimeMs);
        if (!same) range = null;
    }
    if (range === 'unsatisfiable') {
        return new Response(null, { status: 416, headers: { ...headers, 'content-range': `bytes */${stat.size}`, 'content-length': '0' } });
    }
    if (range !== null) {
        const [start, end] = range;
        const length = String(end - start + 1);
        const partial = { ...headers, 'content-range': `bytes ${start}-${end}/${stat.size}`, 'content-length': length, [CONTENT_LENGTH_HEADER]: length };
        return new Response(method === 'HEAD' ? null : stream(file, start, end), { status: 206, headers: partial });
    }
    headers['content-length'] = String(stat.size);
    // Next drops Content-Length; src/contentLength.ts puts it back from this one.
    headers[CONTENT_LENGTH_HEADER] = String(stat.size);
    return new Response(method === 'HEAD' || stat.size === 0 ? null : stream(file), { status: 200, headers });
}
