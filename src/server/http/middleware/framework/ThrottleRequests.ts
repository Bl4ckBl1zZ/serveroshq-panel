/**
 * Illuminate\Routing\Middleware\ThrottleRequests as App\Http\Middleware\ThrottlePerRoute
 * (`throttle` alias): `throttle:10,1` (attempts, decay minutes[, prefix]) or a
 * named limiter `throttle:login`.
 *
 * - Plain limits key on sha1(user id) or sha1(domain|ip), plus ThrottlePerRoute's
 *   `|sha1(route name or "METHODS uri")`, so each route counts separately.
 * - Named limiters (RateLimiter.for, the app's in rateLimiters.ts) key on md5(name . limit key).
 * - Responses carry X-RateLimit-Limit / X-RateLimit-Remaining; a refusal is a
 *   ThrottleRequestsException (429 'Too Many Attempts.') with Retry-After and
 *   X-RateLimit-Reset, or the limit's own response callback.
 */
import crypto from 'node:crypto';
import { nowMs } from '@/server/laravel/clockState';
import { Limit, namedLimiterKey, RateLimiter, Unlimited } from '@/server/laravel/rateLimiter';
import { domainHost } from '../../router';
import { Edition } from '@/server/support/Edition';
import { HttpResponse, HttpResponseException, ThrottleRequestsException } from '../../responses';
import '../../rateLimiters';
import type { Request } from '../../Request';
import type { Middleware, Next } from '../../types';

const sha1 = (s: string) => crypto.createHash('sha1').update(s, 'utf8').digest('hex');

interface ResolvedLimit {
    key: string;
    maxAttempts: number;
    decaySeconds: number;
    afterCallback: ((res: HttpResponse) => boolean) | null;
    responseCallback: ((req: Request, headers: Record<string, string>) => HttpResponse | Promise<HttpResponse>) | null;
}

/** ThrottleRequests::resolveRequestSignature + ThrottlePerRoute's route suffix. */
export function requestSignature(req: Request): string {
    const user = req.user<{ getKey(): unknown }>();
    let base: string;
    if (user) base = sha1(String(user.getKey()));
    else if (req.route) base = sha1(`${domainHost(req.route.def.domain[Edition.current()] ?? null) ?? ''}|${req.ip()}`);
    else throw new Error('Unable to generate the request signature. Route unavailable.');
    const def = req.route?.def;
    const which = def ? (def.name ?? `${def.methods.join('|')} ${def.uri}`) : '';
    return `${base}|${sha1(which)}`;
}

function resolveMaxAttempts(req: Request, max: string): number {
    let value = max;
    if (value.includes('|')) value = value.split('|', 2)[req.user() ? 1 : 0];
    if (!/^\d+$/.test(value)) {
        const user = req.user<{ getAttribute(k: string): unknown }>();
        const attr = user?.getAttribute(value);
        if (attr !== undefined && attr !== null) return Number(attr);
        throw new Error(`Rate limiter [${value}] is not defined.`);
    }
    return Number(value);
}

function headersFor(maxAttempts: number, remaining: number, retryAfter: number | null = null): Record<string, string> {
    const headers: Record<string, string> = { 'X-RateLimit-Limit': String(maxAttempts), 'X-RateLimit-Remaining': String(remaining) };
    if (retryAfter !== null) {
        headers['Retry-After'] = String(retryAfter);
        headers['X-RateLimit-Reset'] = String(Math.floor(nowMs() / 1000) + retryAfter);
    }
    return headers;
}

function isResponse(v: unknown): v is HttpResponse {
    return v instanceof HttpResponse;
}

async function handleRequest(req: Request, next: Next, limits: ResolvedLimit[]): Promise<HttpResponse> {
    for (const limit of limits) {
        if (await RateLimiter.tooManyAttempts(limit.key, limit.maxAttempts)) {
            const retryAfter = await RateLimiter.availableIn(limit.key);
            const headers = headersFor(limit.maxAttempts, 0, retryAfter);
            if (limit.responseCallback) throw new HttpResponseException(await limit.responseCallback(req, headers));
            throw new ThrottleRequestsException('Too Many Attempts.', headers);
        }
    }
    for (const limit of limits) if (!limit.afterCallback) await RateLimiter.hit(limit.key, limit.decaySeconds);
    const res = await next(req);
    for (const limit of limits) {
        if (limit.afterCallback && limit.afterCallback(res)) await RateLimiter.hit(limit.key, limit.decaySeconds);
        const remaining = await RateLimiter.retriesLeft(limit.key, limit.maxAttempts);
        const current = res.headers.get('x-ratelimit-remaining');
        if (current !== null && Number(current) <= remaining) continue;
        for (const [k, v] of Object.entries(headersFor(limit.maxAttempts, remaining))) res.headers.set(k, v);
    }
    return res;
}

export const throttlePerRoute: Middleware = async (req, next, ...params) => {
    const [maxAttempts = '60', decayMinutes = '1', prefix = ''] = params;
    // ThrottleRequests::handle: exactly one argument naming a registered limiter uses it.
    const named = params.length === 1 ? RateLimiter.limiter(maxAttempts) : undefined;
    if (named) {
        const result = await named(req);
        if (result instanceof Unlimited) return next(req);
        if (isResponse(result)) return result;
        const limits = (Array.isArray(result) ? result : [result]) as Limit[];
        return handleRequest(
            req,
            next,
            limits.map((l) => ({
                key: namedLimiterKey(maxAttempts, l.key),
                maxAttempts: l.maxAttempts,
                decaySeconds: l.decaySeconds,
                afterCallback: (l.afterCallback as ResolvedLimit['afterCallback']) ?? null,
                responseCallback: (l.responseCallback as ResolvedLimit['responseCallback']) ?? null,
            })),
        );
    }
    return handleRequest(req, next, [
        {
            key: prefix + requestSignature(req),
            maxAttempts: resolveMaxAttempts(req, maxAttempts),
            decaySeconds: 60 * Number(decayMinutes),
            afterCallback: null,
            responseCallback: null,
        },
    ]);
};
