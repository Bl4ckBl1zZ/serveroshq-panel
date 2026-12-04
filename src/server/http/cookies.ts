/**
 * Cookies: Illuminate\Cookie\CookieJar (the `Cookie` facade), the cookie value
 * prefix of Illuminate\Cookie\CookieValuePrefix and the EncryptCookies
 * encryption format.
 *
 *   Cookie.queue('locale', 'de', 60 * 24 * 365);   // sent with this request's response
 *   Cookie.queue(Cookie.forget('remember_web_...'));
 *   Cookie.hasQueued('locale');
 *
 * Encrypted value (Laravel 13, serialize off):
 *   encryptString(hash_hmac('sha1', name.'v2', <decoded APP_KEY>).'|'.value)
 * Unencrypted cookies are listed in bootstrap/app.php (`encryptCookies(except: [...])`).
 *
 * The jar lives in the request scope (`scoped('cookie.jar')`), so code anywhere
 * in a request can queue cookies; AddQueuedCookiesToResponse attaches them.
 */
import { cookieValuePrefix, validateCookieValuePrefix } from '@/server/laravel/hmac';
import { scoped, setScoped } from '@/server/context';
import { config } from '@/server/laravel/config';
import { crypt, DecryptException } from '@/server/laravel/encrypter';
import type { QueuedCookie } from './responses';

/** bootstrap/app.php `encryptCookies(except: [...])`; 'workspace' is ResolveWorkspacePath::COOKIE. */
export const UNENCRYPTED_COOKIES = ['appearance', 'sidebar_state', 'cookie_consent', 'locale', 'ask_chat', 'workspace'];

/** CookieJar::forever and SessionGuard::$rememberDuration: 576000 minutes. */
export const FOREVER_MINUTES = 576000;

export { cookieValuePrefix, removeCookieValuePrefix, validateCookieValuePrefix as validateCookieValue } from '@/server/laravel/hmac';

/** Whether EncryptCookies leaves this cookie alone. */
export function isUnencryptedCookie(name: string): boolean {
    return UNENCRYPTED_COOKIES.includes(name);
}

/** EncryptCookies::encrypt for one value. */
export function encryptCookieValue(name: string, value: string): string {
    return crypt().encryptString(cookieValuePrefix(name, crypt().getKey()) + value);
}

/** EncryptCookies::decrypt for one value: the plain value, or null when invalid. */
export function decryptCookieValue(name: string, value: string): string | null {
    try {
        const decrypted = crypt().decryptString(value);
        return validateCookieValuePrefix(name, decrypted, crypt().getAllKeys());
    } catch (e) {
        if (e instanceof DecryptException || e instanceof Error) return null;
        throw e;
    }
}

/** Session cookie defaults from config/session.php. */
export function sessionCookieOptions(): Pick<QueuedCookie, 'path' | 'domain' | 'secure' | 'httpOnly' | 'sameSite'> {
    const secure = config<boolean | null>('session.secure', null);
    return {
        path: config<string>('session.path', '/'),
        domain: config<string | null>('session.domain', null) || null,
        secure: secure === null || secure === undefined ? undefined : Boolean(secure),
        httpOnly: config<boolean>('session.http_only', true) !== false,
        sameSite: (config<string | null>('session.same_site', 'lax') ?? undefined) as QueuedCookie['sameSite'],
    };
}

export class CookieJar {
    protected queued = new Map<string, QueuedCookie>();

    /** Cookie::make(name, value, minutes, path, domain, secure, httpOnly, raw, sameSite). */
    make(name: string, value: string, minutes = 0, options: Partial<QueuedCookie> = {}): QueuedCookie {
        const defaults = sessionCookieOptions();
        return { ...defaults, name, value, minutes, ...options };
    }

    forever(name: string, value: string, options: Partial<QueuedCookie> = {}): QueuedCookie {
        return this.make(name, value, FOREVER_MINUTES, options);
    }

    /** An expired cookie that makes the browser drop `name`. */
    forget(name: string, path: string | null = null, domain: string | null = null): QueuedCookie {
        return this.make(name, '', -2628000, { ...(path ? { path } : {}), ...(domain ? { domain } : {}) });
    }

    /** queue(cookie) or queue(name, value, minutes). */
    queue(cookieOrName: QueuedCookie | string, value?: string, minutes = 0, options: Partial<QueuedCookie> = {}): void {
        const cookie = typeof cookieOrName === 'string' ? this.make(cookieOrName, value ?? '', minutes, options) : cookieOrName;
        this.queued.set(cookie.name, cookie);
    }

    /** Queue a forget for `name`. */
    expire(name: string, path: string | null = null, domain: string | null = null): void {
        this.queue(this.forget(name, path, domain));
    }

    unqueue(name: string): void {
        this.queued.delete(name);
    }

    hasQueued(name: string): boolean {
        return this.queued.has(name);
    }

    queuedCookie(name: string): QueuedCookie | null {
        return this.queued.get(name) ?? null;
    }

    getQueuedCookies(): QueuedCookie[] {
        return [...this.queued.values()];
    }

    flushQueuedCookies(): void {
        this.queued.clear();
    }
}

/** The request's cookie jar (a throwaway one outside a request scope). */
export function cookieJar(): CookieJar {
    let jar = scoped<CookieJar>('cookie.jar');
    if (!jar) {
        jar = new CookieJar();
        setScoped('cookie.jar', jar);
    }
    return jar;
}

/** Cookie facade. */
export const Cookie = {
    make: (name: string, value: string, minutes = 0, options: Partial<QueuedCookie> = {}) => cookieJar().make(name, value, minutes, options),
    forever: (name: string, value: string, options: Partial<QueuedCookie> = {}) => cookieJar().forever(name, value, options),
    forget: (name: string, path: string | null = null, domain: string | null = null) => cookieJar().forget(name, path, domain),
    queue: (cookieOrName: QueuedCookie | string, value?: string, minutes = 0, options: Partial<QueuedCookie> = {}) => cookieJar().queue(cookieOrName, value, minutes, options),
    expire: (name: string, path: string | null = null, domain: string | null = null) => cookieJar().expire(name, path, domain),
    unqueue: (name: string) => cookieJar().unqueue(name),
    hasQueued: (name: string) => cookieJar().hasQueued(name),
    queued: (name: string) => cookieJar().queuedCookie(name),
    getQueuedCookies: () => cookieJar().getQueuedCookies(),
};
