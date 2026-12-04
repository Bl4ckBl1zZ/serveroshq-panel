/**
 * How a request reaches the kernel from Next.js (used by src/proxy.ts, the
 * dispatch route handler and requirePage):
 *
 * - proxy.ts decides: page navigations (GET of a route that renders an Inertia
 *   page, accepting HTML or an RSC payload, no X-Inertia) go to the App Router
 *   page; everything else is rewritten to `/dispatch/<path>` (route handler).
 * - It forwards the ORIGINAL url and client address in request headers
 *   (x-serveros-url, x-serveros-ip) with an HMAC over both in x-serveros-proxy,
 *   keyed by APP_KEY. Incoming copies of these headers are dropped first, so a
 *   client can't forge them; the receivers only trust them when the HMAC matches.
 * - For page navigations it makes sure a session cookie exists (server
 *   components can't set cookies): a new id is encrypted like EncryptCookies
 *   and set on both the forwarded request and the response.
 */
import crypto from 'node:crypto';
import { config } from '@/server/laravel/config';
import { decryptCookieValue, encryptCookieValue } from './cookies';
import { matchRoute } from './router';
import { Session } from './session';
import { sessionConfig } from './sessionHandlers';

export const URL_HEADER = 'x-serveros-url';
export const IP_HEADER = 'x-serveros-ip';
export const SIGNATURE_HEADER = 'x-serveros-proxy';
export const INTERNAL_HEADERS = [URL_HEADER, IP_HEADER, SIGNATURE_HEADER];

/** The prefix the proxy rewrites non-page requests to. */
export const DISPATCH_PREFIX = '/dispatch';

function key(): string {
    return String(config('app.key') ?? process.env.APP_KEY ?? '');
}

export function signForwarded(url: string, ip: string): string {
    return crypto.createHmac('sha256', key()).update(`serveros-proxy|${url}|${ip}`, 'utf8').digest('hex');
}

/** The forwarded original URL and client address, when the proxy's signature holds. */
export function forwarded(headers: Headers): { url: string; ip: string } | null {
    const url = headers.get(URL_HEADER);
    const ip = headers.get(IP_HEADER) ?? '';
    const sig = headers.get(SIGNATURE_HEADER);
    if (!url || !sig || !key()) return null;
    const expected = signForwarded(url, ip);
    if (expected.length !== sig.length || !crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(sig))) return null;
    return { url, ip };
}

/**
 * REMOTE_ADDR as well as Next.js can tell: the right-most X-Forwarded-For entry
 * (Next.js sets it to the socket address when absent; a reverse proxy in front
 * appends the address it saw).
 */
export function clientIp(headers: Headers): string {
    const list = (headers.get('x-forwarded-for') ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    const ip = list[list.length - 1] ?? headers.get('x-real-ip') ?? '127.0.0.1';
    return ip.replace(/^::ffff:/, '');
}

/** The URL the client asked for (scheme from X-Forwarded-Proto as Next.js sets it). */
export function originalUrl(requestUrl: string, headers: Headers): string {
    const u = new URL(requestUrl);
    const host = headers.get('host') ?? u.host;
    const proto = (headers.get('x-forwarded-proto') ?? u.protocol.replace(':', '')).split(',')[0].trim();
    return `${proto}://${host}${u.pathname}${u.search}`;
}

/** Page navigation (App Router) or kernel dispatch (route handler)? */
/**
 * A browser loading a URL (GET that takes HTML, not an Inertia visit or an XHR). The proxy runs
 * the kernel for every one of these, page route or not: a download or a JSON route goes back as
 * the kernel answers it, and an error Laravel shows as the errors/Error page (ErrorPage::respond)
 * is drawn by the App Router like any page.
 */
export function isBrowserNavigation(method: string, headers: Headers): boolean {
    if (method.toUpperCase() !== 'GET') return false;
    if (headers.get('x-inertia') || headers.get('x-requested-with') === 'XMLHttpRequest') return false;
    // Next.js strips the RSC flight headers before the proxy runs, so client
    // navigations show up with a generic Accept: anything that takes HTML or
    // any type is a page; JSON-only (and other specific) requests are not.
    const accept = (headers.get('accept') ?? '').trim();
    return accept === '' || accept.includes('text/html') || accept.includes('*/*') || accept.includes('text/x-component') || headers.get('rsc') === '1';
}

export function classify(method: string, url: string, headers: Headers): 'page' | 'dispatch' {
    if (!isBrowserNavigation(method, headers)) return 'dispatch';
    const u = new URL(url);
    const match = matchRoute('GET', u.hostname, u.pathname);
    if (!match || 'methodNotAllowed' in match) return 'dispatch';
    return match.def.page ? 'page' : 'dispatch';
}

/** The session cookie the page render will use: the current one if valid, else a new id (encrypted). */
export function ensureSessionCookie(cookieHeader: string | null): { name: string; value: string; created: boolean } {
    const cfg = sessionConfig();
    const raw = parseCookie(cookieHeader, cfg.cookie);
    if (raw) {
        const id = decryptCookieValue(cfg.cookie, raw);
        if (id && Session.isValidId(id)) return { name: cfg.cookie, value: raw, created: false };
    }
    return { name: cfg.cookie, value: encryptCookieValue(cfg.cookie, Session.generateId()), created: true };
}

function parseCookie(header: string | null, name: string): string | null {
    for (const part of (header ?? '').split(';')) {
        const i = part.indexOf('=');
        if (i !== -1 && part.slice(0, i).trim() === name) {
            const v = part.slice(i + 1).trim();
            try {
                return decodeURIComponent(v);
            } catch {
                return v;
            }
        }
    }
    return null;
}

/**
 * SecurityHeaders for page renders (the kernel's response headers can't leave
 * a server component, so the proxy sets the same ones on page responses).
 */
export function pageSecurityHeaders(url: string): Record<string, string> {
    const headers: Record<string, string> = {
        'content-security-policy': "frame-ancestors 'self'",
        'x-frame-options': 'SAMEORIGIN',
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'strict-origin-when-cross-origin',
        vary: 'X-Inertia',
    };
    if (url.startsWith('https://') && String(config('app.url') ?? '').startsWith('https://')) headers['strict-transport-security'] = 'max-age=31536000';
    return headers;
}

/** Replace (or add) one cookie in a Cookie header. */
export function withCookie(header: string | null, name: string, value: string): string {
    const parts = (header ?? '')
        .split(';')
        .map((p) => p.trim())
        .filter((p) => p !== '' && p.slice(0, p.indexOf('=')).trim() !== name);
    parts.push(`${name}=${encodeURIComponent(value)}`);
    return parts.join('; ');
}
