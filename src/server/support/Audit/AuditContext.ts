/**
 * App\Support\Audit\AuditContext (app/Support/Audit/AuditContext.php): what an
 * audit entry knows about the request it came from, and the "recorded" flag the
 * coverage check (AuditCoverage, run on every test request) reads.
 *
 *   AuditContext.markRecorded();       // Activity/AccountEvent/AdminAction writes do this
 *   AuditContext.nothingChanged();     // an #[Audited] action that had nothing to record
 *   await AuditContext.within({ via: 'mcp' }, () => ...);
 *
 * The request is the scoped one (`scoped('request')`), only once routed, like
 * PHP's `app('request')->route() !== null`.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import crypto from 'node:crypto';
import { scoped } from '@/server/context';
import { config } from '@/server/laravel/config';
import { Str } from '@/server/laravel/str';
import { __, getLocale, setLocale } from '@/server/laravel/translator';
import { Impersonation } from '@/server/http/impersonation';
import { COUNTRY } from '@/server/http/middleware/app/TrustCloudflare';
import type { Request } from '@/server/http/Request';
import { AUDIT_RECORDED } from './AuditCoverage';

const REQUEST_ID = 'audit.request_id';

interface HasId {
    getAttribute(key: string): unknown;
}

/** Set while `detached()` runs its work. On globalThis, as the `within()` stack is. */
const detachedShared = globalThis as unknown as Record<symbol, AsyncLocalStorage<true> | undefined>;
const detachedStorage = (detachedShared[Symbol.for('serveros.audit.detached')] ??= new AsyncLocalStorage<true>());

function request(): Request | null {
    if (detachedStorage.getStore()) return null;
    const req = scoped<Request>('request');
    return req && req.route ? req : null;
}

/**
 * The `within()` stack (static in PHP, which is one request per process). Kept per async
 * context, so concurrent jobs, scheduler ticks and requests never see each other's entries.
 * On globalThis like src/server/context.ts, so every bundle copy shares it.
 */
const viaShared = globalThis as unknown as Record<symbol, AsyncLocalStorage<readonly Record<string, unknown>[]> | undefined>;
const viaStorage = (viaShared[Symbol.for('serveros.audit.via')] ??= new AsyncLocalStorage<readonly Record<string, unknown>[]>());

function viaStack(): readonly Record<string, unknown>[] {
    return viaStorage.getStore() ?? [];
}

export const AuditContext = {
    SUPPORT: 'ServerOS Support',
    /** Chats people act from (buttons and commands), kept as an entry's via. */
    CHATS: ['slack', 'discord', 'telegram', 'teams'] as readonly string[],

    viewAsSession(user: HasId | null): number | null {
        const req = request();
        if (req === null || user === null) return null;
        const current = req.user<HasId>();
        if (current === null || current.getAttribute('id') !== user.getAttribute('id')) return null;
        if (AuditContext.via().via === 'workflow') return null;
        return Impersonation.sessionId(req);
    },

    isRequestUser(user: HasId): boolean {
        const current = request()?.user<HasId>() ?? null;
        return current !== null && current.getAttribute('id') === user.getAttribute('id');
    },

    supportName(): string {
        return __(AuditContext.SUPPORT);
    },

    async inEnglish<T>(work: () => T | Promise<T>): Promise<T> {
        const locale = getLocale();
        if (locale === 'en') return work();
        setLocale('en');
        try {
            return await work();
        } finally {
            setLocale(locale);
        }
    },

    goneKey(email: string): string {
        return 'gone-' + crypto.createHmac('sha256', String(config('app.key') ?? '')).update(email.toLowerCase()).digest('hex').slice(0, 12);
    },

    async within<T>(via: Record<string, unknown>, work: () => T | Promise<T>): Promise<T> {
        return await viaStorage.run([...viaStack(), via], work);
    },

    /**
     * Runs `work` as if no request were making it: for an entry about something the panel did
     * later, which the request that happened to set it off (someone else's cancel) doesn't own.
     * Nothing of it (its source, client, address, browser) goes in, and it isn't marked as what
     * that request recorded.
     */
    async detached<T>(work: () => T | Promise<T>): Promise<T> {
        return await detachedStorage.run(true, work);
    },

    via(): Record<string, unknown> {
        if (detachedStorage.getStore()) return {};
        const stack = viaStack();
        return stack.length === 0 ? {} : stack[stack.length - 1];
    },

    sessionId(): number | null {
        const req = request();
        return req === null ? null : Impersonation.sessionId(req);
    },

    ip(): string | null {
        return request()?.ip() ?? null;
    },

    country(): string | null {
        const country = request()?.attributes.get(COUNTRY);
        return typeof country === 'string' ? country : null;
    },

    userAgent(): string | null {
        const agent = request()?.userAgent() ?? null;
        return agent === null || agent === '' ? null : Array.from(agent).slice(0, 255).join('');
    },

    requestId(): string | null {
        const req = request();
        if (req === null) return null;
        if (!req.attributes.has(REQUEST_ID)) req.attributes.set(REQUEST_ID, Str.uuid());
        return req.attributes.get(REQUEST_ID) as string;
    },

    markRecorded(): void {
        request()?.attributes.set(AUDIT_RECORDED, true);
    },

    nothingChanged(): void {
        AuditContext.markRecorded();
    },

    forgetRecorded(): void {
        request()?.attributes.delete(AUDIT_RECORDED);
    },

    recorded(req: Request | null = null): boolean {
        return Boolean((req ?? request())?.attributes.get(AUDIT_RECORDED) ?? false);
    },

    source(meta: Record<string, unknown> = {}): string {
        const req = request();
        const via = meta.via;
        if (via === 'mcp' || via === 'assistant') return 'mcp';
        if (via === 'workflow') return 'workflow';
        if (typeof via === 'string' && AuditContext.CHATS.includes(via)) return 'chat';
        if (req === null) return 'system';
        if (req.is('api/gateway/*', 'api/daemon/*')) return 'machine';
        if (req.is('api/*', 'scim/*', 'oauth/token', 'oauth/revoke')) return 'api';
        return 'web';
    },
};
