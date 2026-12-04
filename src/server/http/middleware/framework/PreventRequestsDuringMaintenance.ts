/**
 * Illuminate\Foundation\Http\Middleware\PreventRequestsDuringMaintenance with the
 * file driver: maintenance is on while `storage/framework/down` exists (the JSON
 * `php artisan down` writes). Honours `secret` (bypass cookie `laravel_maintenance`),
 * `redirect`, `template`, `status`, `retry`, `refresh`.
 * The storage directory comes from storagePath() (laravel/paths.ts).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import { storagePath } from '@/server/laravel/paths';
import { nowMs } from '@/server/laravel/clockState';
import { redirect } from '../../redirect';
import { HttpException, HttpResponse } from '../../responses';
import type { Request } from '../../Request';
import type { Middleware } from '../../types';

interface DownFile {
    except?: string[];
    redirect?: string;
    retry?: number;
    refresh?: number;
    secret?: string;
    status?: number;
    template?: string;
}

const neverPrevent: string[] = [];

export const MaintenanceMode = {
    file: () => storagePath('framework/down'),
    active: () => fs.existsSync(MaintenanceMode.file()),
    data: (): DownFile => JSON.parse(fs.readFileSync(MaintenanceMode.file(), 'utf8')) as DownFile,
    except(uris: string | string[]): void {
        neverPrevent.push(...(Array.isArray(uris) ? uris : [uris]));
    },
};

/** MaintenanceModeBypassCookie::create / isValid. */
export const MaintenanceModeBypassCookie = {
    value(secret: string, expiresAt = Math.floor(nowMs() / 1000) + 12 * 3600): string {
        const mac = crypto.createHmac('sha256', secret).update(String(expiresAt)).digest('hex');
        return Buffer.from(JSON.stringify({ expires_at: expiresAt, mac })).toString('base64');
    },
    isValid(cookie: string, secret: string): boolean {
        try {
            const payload = JSON.parse(Buffer.from(cookie, 'base64').toString('utf8')) as { expires_at?: number; mac?: string };
            if (!payload || typeof payload.expires_at !== 'number' || typeof payload.mac !== 'string') return false;
            const mac = crypto.createHmac('sha256', secret).update(String(payload.expires_at)).digest('hex');
            return mac.length === payload.mac.length && crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(payload.mac)) && payload.expires_at * 1000 > nowMs();
        } catch {
            return false;
        }
    },
};

function headersFor(data: DownFile): Record<string, string> {
    const headers: Record<string, string> = {};
    if (data.retry !== undefined) headers['Retry-After'] = String(data.retry);
    if (data.refresh !== undefined) headers['Refresh'] = String(data.refresh);
    return headers;
}

function inExceptArray(req: Request): boolean {
    return neverPrevent.some((e) => {
        const p = e === '/' ? e : e.replace(/^\/+|\/+$/g, '');
        return req.fullUrl() === p || req.is(p);
    });
}

export const preventRequestsDuringMaintenance: Middleware = async (req, next) => {
    if (inExceptArray(req) || !MaintenanceMode.active()) return next(req);
    let data: DownFile;
    try {
        data = MaintenanceMode.data();
    } catch (e) {
        if (!MaintenanceMode.active()) return next(req);
        throw e;
    }
    if (typeof data.secret === 'string' && data.secret === req.path()) {
        return redirect()
            .intended('/')
            .cookie('laravel_maintenance', MaintenanceModeBypassCookie.value(data.secret), { minutes: 12 * 60, raw: true });
    }
    const bypass = req.cookie('laravel_maintenance');
    if (typeof data.secret === 'string' && bypass && MaintenanceModeBypassCookie.isValid(bypass, data.secret)) return next(req);
    if (data.redirect !== undefined && !req.expectsJson()) {
        const target = data.redirect === '/' ? '/' : data.redirect.replace(/^\/+|\/+$/g, '');
        if (req.path() !== target) return redirect(target);
    }
    if (data.template !== undefined && !req.expectsJson()) {
        return new HttpResponse(data.template, data.status ?? 503, { 'content-type': 'text/html; charset=UTF-8', ...headersFor(data) });
    }
    throw new HttpException(data.status ?? 503, 'Service Unavailable', headersFor(data));
};
