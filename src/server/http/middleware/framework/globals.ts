/**
 * The framework's global middleware (bootstrap/app.php defaults):
 *
 * - TrustProxies: no proxies are trusted (Laravel's default without `trustProxies(at:)`),
 *   so X-Forwarded-* headers are ignored by Laravel code. `TrustProxies.at([...])` turns it on.
 *   Note: the Next.js entry already derives scheme/host from the proxy that Next itself trusts.
 * - TrimStrings: trims query and body strings, except password fields and
 *   bootstrap/app.php's `db_password`, `mail_password`.
 * - ConvertEmptyStringsToNull: '' becomes null in query and body.
 * - ValidatePostSize: 413 when Content-Length exceeds post_max_size (64M, docker/self-hosted/php.ini).
 * - EnsureGetOnRedirect (Inertia): 302 -> 303 for Inertia PUT/PATCH/DELETE.
 */
import { BlockList, isIP } from 'node:net';
import { env } from '@/server/laravel/env';
import { HttpException } from '../../responses';
import type { Middleware } from '../../types';

// ------------------------------------------------------------ TrustProxies

const trust = { proxies: [] as string[] };

export const TrustProxies = {
    /** $middleware->trustProxies(at: [...]) ('*' trusts the direct peer, whatever its address). */
    at(proxies: string[] | '*'): void {
        trust.proxies = proxies === '*' ? ['*'] : proxies;
    },
    flushState(): void {
        trust.proxies = [];
    },
};

/** Whether `ip` is inside any of the CIDR ranges / addresses (Symfony IpUtils::checkIp). */
export function ipInRanges(ip: string, ranges: readonly string[]): boolean {
    const family = isIP(ip);
    if (!family) return false;
    const list = new BlockList();
    for (const range of ranges) {
        const [addr, bits] = range.split('/');
        const fam = isIP(addr);
        if (!fam) continue;
        const type = fam === 6 ? 'ipv6' : 'ipv4';
        if (bits === undefined) list.addAddress(addr, type);
        else list.addSubnet(addr, Number(bits), type);
    }
    return list.check(ip, family === 6 ? 'ipv6' : 'ipv4');
}

export const trustProxies: Middleware = (req, next) => {
    if (!trust.proxies.length) return next(req);
    const remote = req.ip();
    if (!trust.proxies.includes('*') && !ipInRanges(remote, trust.proxies)) return next(req);
    const forwarded = (req.header('x-forwarded-for') ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    // The client is the right-most address that is not a trusted proxy. '*' trusts only the
    // direct peer (Laravel's TrustProxies turns it into REMOTE_ADDR), never entries the client wrote.
    for (let i = forwarded.length - 1; i >= 0; i--) {
        if (trust.proxies.includes('*') ? forwarded[i] !== remote : !ipInRanges(forwarded[i], trust.proxies)) {
            req.setIp(forwarded[i]);
            break;
        }
    }
    return next(req);
};

// ------------------------------------------------------------ TrimStrings / ConvertEmptyStringsToNull

type Bag = Record<string, unknown>;

function transformBag(bag: Bag, fn: (key: string, value: string) => unknown, prefix = ''): Bag {
    const out: Bag = Array.isArray(bag) ? ([] as unknown as Bag) : {};
    for (const [k, v] of Object.entries(bag)) {
        const key = prefix ? `${prefix}.${k}` : k;
        if (typeof v === 'string') out[k] = fn(key, v);
        else if (v && typeof v === 'object' && (Array.isArray(v) || Object.getPrototypeOf(v) === Object.prototype)) out[k] = transformBag(v as Bag, fn, key);
        else out[k] = v;
    }
    return out;
}

/** TrimStrings::$neverTrim plus bootstrap/app.php `trimStrings(except: [...])`. */
export const TRIM_EXCEPT = ['current_password', 'password', 'password_confirmation', 'db_password', 'mail_password'];

const TRIM_RE = /^[\s﻿​‎]+|[\s﻿​‎]+$/gu;

export const trimStrings: Middleware = (req, next) => {
    const fn = (key: string, value: string) => (TRIM_EXCEPT.includes(key) ? value : value.replace(TRIM_RE, ''));
    req.query = transformBag(req.query, fn);
    req.request = transformBag(req.request, fn);
    return next(req);
};

export const convertEmptyStringsToNull: Middleware = (req, next) => {
    const fn = (_key: string, value: string) => (value === '' ? null : value);
    req.query = transformBag(req.query, fn);
    req.request = transformBag(req.request, fn);
    return next(req);
};

// ------------------------------------------------------------ ValidatePostSize

/** PHP's shorthand bytes (64M). */
export function iniBytes(value: string): number {
    const m = /^\s*(\d+)\s*([kmg]?)\s*$/i.exec(value);
    if (!m) return 0;
    const n = Number(m[1]);
    return n * ({ '': 1, k: 1024, m: 1024 ** 2, g: 1024 ** 3 } as Record<string, number>)[m[2].toLowerCase()];
}

export const validatePostSize: Middleware = (req, next) => {
    const max = iniBytes(String(env('POST_MAX_SIZE', '64M') ?? '64M'));
    const length = Number(req.header('content-length') ?? 0);
    if (max > 0 && length > max) throw new HttpException(413, 'The POST data is too large.');
    return next(req);
};

// ------------------------------------------------------------ Inertia EnsureGetOnRedirect

export const ensureGetOnRedirect: Middleware = async (req, next) => {
    const res = await next(req);
    if (res.status === 302 && req.inertia() && ['PUT', 'PATCH', 'DELETE'].includes(req.method)) res.status = 303;
    return res;
};
