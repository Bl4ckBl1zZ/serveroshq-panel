/**
 * Illuminate\Http\Middleware\HandleCors with fruitcake/php-cors. The app has no
 * config/cors.php, so the framework default applies (paths api/* and
 * sanctum/csrf-cookie, any origin/method/header, max_age 0, no credentials);
 * `config('cors')` overrides it when the config port adds the file.
 */
import { config } from '@/server/laravel/config';
import { HttpResponse } from '../../responses';
import type { Request } from '../../Request';
import type { Middleware } from '../../types';

interface CorsOptions {
    paths: string[];
    allowed_methods: string[];
    allowed_origins: string[];
    allowed_origins_patterns: string[];
    allowed_headers: string[];
    exposed_headers: string[];
    max_age: number | null;
    supports_credentials: boolean;
}

const DEFAULTS: CorsOptions = {
    paths: ['api/*', 'sanctum/csrf-cookie'],
    allowed_methods: ['*'],
    allowed_origins: ['*'],
    allowed_origins_patterns: [],
    allowed_headers: ['*'],
    exposed_headers: [],
    max_age: 0,
    supports_credentials: false,
};

function options(): CorsOptions {
    return { ...DEFAULTS, ...(config<Partial<CorsOptions>>('cors', {}) ?? {}) };
}

function vary(res: HttpResponse, header: string): void {
    const current = res.headers.get('vary');
    if (!current) res.headers.set('vary', header);
    else if (!current.split(',').map((s) => s.trim().toLowerCase()).includes(header.toLowerCase())) res.headers.set('vary', `${current}, ${header}`);
}

function originAllowed(o: CorsOptions, origin: string | null): boolean {
    if (o.allowed_origins.includes('*')) return true;
    if (origin === null) return false;
    if (o.allowed_origins.includes(origin)) return true;
    return o.allowed_origins_patterns.some((p) => new RegExp(p.replace(/^#|#[a-z]*$/g, '')).test(origin));
}

function allowOrigin(res: HttpResponse, req: Request, o: CorsOptions): void {
    const origin = req.header('origin');
    if (o.allowed_origins.includes('*') && !o.supports_credentials) {
        res.headers.set('access-control-allow-origin', '*');
        return;
    }
    if (o.allowed_origins.length === 1 && !o.allowed_origins.includes('*') && !o.allowed_origins_patterns.length) {
        res.headers.set('access-control-allow-origin', o.allowed_origins[0]);
        return;
    }
    if (origin !== null && originAllowed(o, origin)) res.headers.set('access-control-allow-origin', origin);
    vary(res, 'Origin');
}

function hasMatchingPath(req: Request, o: CorsOptions): boolean {
    return o.paths.some((p) => {
        const path = p === '/' ? p : p.replace(/^\/+|\/+$/g, '');
        return req.fullUrl() === path || req.is(path);
    });
}

export const handleCors: Middleware = async (req, next) => {
    const o = options();
    if (!hasMatchingPath(req, o)) return next(req);
    if (req.method === 'OPTIONS' && req.hasHeader('access-control-request-method')) {
        const res = new HttpResponse(null, 204);
        if (o.supports_credentials) res.headers.set('access-control-allow-credentials', 'true');
        allowOrigin(res, req, o);
        const requested = (req.header('access-control-request-method') ?? '').toUpperCase();
        res.headers.set('access-control-allow-methods', o.allowed_methods.includes('*') ? requested : o.allowed_methods.join(', ').toUpperCase());
        if (o.allowed_headers.includes('*')) {
            res.headers.set('access-control-allow-headers', req.header('access-control-request-headers') ?? '');
            vary(res, 'Access-Control-Request-Headers');
        } else res.headers.set('access-control-allow-headers', o.allowed_headers.join(', '));
        if (o.max_age !== null) res.headers.set('access-control-max-age', String(o.max_age));
        vary(res, 'Access-Control-Request-Method');
        return res;
    }
    const res = await next(req);
    if (req.method === 'OPTIONS') vary(res, 'Access-Control-Request-Method');
    allowOrigin(res, req, o);
    if (res.headers.has('access-control-allow-origin')) {
        if (o.supports_credentials) res.headers.set('access-control-allow-credentials', 'true');
        if (o.exposed_headers.length) res.headers.set('access-control-expose-headers', o.exposed_headers.join(', '));
    }
    return res;
};
