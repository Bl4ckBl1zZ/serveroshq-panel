/**
 * The `local` disk's `serve` route (config/filesystems.php `'serve' => true`): Laravel's
 * Illuminate\Filesystem\ServeFile behind `GET storage/{path}` (storage.local). A temporary,
 * signed URL from Storage::disk('local')->temporaryUrl() opens the file inline.
 */
import path from 'node:path';
import { hasValidRelativeSignature } from '@/server/laravel/url';
import { config } from '@/server/laravel/config';
import { detectMimeType } from '@/server/laravel/validation/files';
import { isProduction } from '@/server/laravel/validation/Validator';
import { Storage } from '@/server/storage';
import { abort, HttpResponse } from '../responses';
import type { Handler } from '../types';

export const routeKey = 'storage.local';

/** filter_var($value, FILTER_VALIDATE_BOOLEAN). */
export function truthy(value: string | null): boolean {
    return value !== null && ['1', 'true', 'on', 'yes'].includes(value.trim().toLowerCase());
}

/** The local disk's path, or null when it would leave the disk (Flysystem's PathTraversalDetected). */
export function diskPath(raw: string): string | null {
    const parts: string[] = [];
    for (const part of raw.replace(/\\/g, '/').split('/')) {
        if (part === '' || part === '.') continue;
        if (part === '..') {
            if (parts.length === 0) return null;
            parts.pop();
            continue;
        }
        parts.push(part);
    }
    return parts.join('/');
}

const TEXT_TYPES: Record<string, string> = {
    txt: 'text/plain', csv: 'text/csv', json: 'application/json', html: 'text/html', css: 'text/css', js: 'text/javascript',
    svg: 'image/svg+xml', pdf: 'application/pdf', xml: 'text/xml', md: 'text/markdown', log: 'text/plain', zip: 'application/zip', gz: 'application/gzip',
    mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime',
};

export const handler: Handler = async (req, params) => {
    const visibility = String(config('filesystems.disks.local.visibility', 'private') ?? 'private');
    const signed = !truthy(req.queryParam<string | null>('upload', null)) && (visibility === 'public' || hasValidRelativeSignature(req));
    if (!signed) abort(isProduction() ? 404 : 403);

    const file = diskPath(String(params.path ?? ''));
    if (file === null) abort(404);
    const disk = Storage.disk('local');
    if (!disk.exists(file)) abort(404);

    const bytes = (await disk.getBytes(file)) ?? Buffer.alloc(0);
    const name = path.posix.basename(file);
    const detected = detectMimeType(bytes);
    const type = detected === 'application/octet-stream' || detected === 'text/plain' ? (TEXT_TYPES[name.split('.').pop()?.toLowerCase() ?? ''] ?? detected) : detected;
    const ascii = name.replace(/[^\x20-\x7e]|["\\%/]/g, '_');
    return new HttpResponse(new Uint8Array(bytes), 200, {
        'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
        'Content-Type': type,
        'Content-Length': String(bytes.length),
        'Content-Disposition': ascii === name ? `inline; filename=${/[\s;,]/.test(name) ? `"${name}"` : name}` : `inline; filename=${ascii}; filename*=utf-8''${encodeURIComponent(name)}`,
    });
};
