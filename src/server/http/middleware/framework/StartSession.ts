/**
 * Illuminate\Session\Middleware\StartSession.
 *
 * Reads the id from the cookie config('session.cookie') (already decrypted by
 * EncryptCookies), starts the session, resolves the signed-in user once (see
 * SessionGuard), runs the GC lottery, stores `_previous.url` for GET page
 * visits (not ajax/prefetch), queues the session cookie and saves.
 *
 * Tests: when the container holds a Session under 'session.store'
 * (`app.instance('session.store', session)`), that one object is used for
 * every request, like Laravel's singleton Store with the array driver.
 */
import { auth } from '@/server/auth';
import { app } from '@/server/laravel/container';
import { Session } from '../../session';
import { sessionConfig, sessionHandler } from '../../sessionHandlers';
import type { Request } from '../../Request';
import type { HttpResponse } from '../../responses';
import type { Middleware } from '../../types';

export const SESSION_STORE_BINDING = 'session.store';

/** The session for this request: the test binding or one built from the cookie. */
export function sessionFor(req: Request): Session {
    if (app.bound(SESSION_STORE_BINDING)) {
        // StartSession::getSession: the id always comes from the cookie (a fresh one without it),
        // so the long-lived test Store keeps its attributes but not a stale stored payload.
        const session = app.make<Session>(SESSION_STORE_BINDING);
        session.setId(req.cookie(session.name));
        return session;
    }
    const cfg = sessionConfig();
    const session = new Session(req.cookie(cfg.cookie) ?? '', cfg.cookie, sessionHandler(cfg.driver));
    return session;
}

export function addSessionCookie(res: HttpResponse, session: Session, req: Request): void {
    const cfg = sessionConfig();
    res.cookies = res.cookies.filter((c) => c.name !== session.name);
    res.cookie(session.name, session.getId(), {
        minutes: cfg.expire_on_close ? 0 : cfg.lifetime,
        path: cfg.path,
        domain: cfg.domain,
        secure: cfg.secure ?? req.secure(),
        httpOnly: cfg.http_only,
        sameSite: cfg.same_site ?? undefined,
    });
}

export const startSession: Middleware = async (req, next) => {
    const cfg = sessionConfig();
    if (!cfg.driver) return next(req);
    const session = sessionFor(req);
    await session.start();
    req.setSession(session);
    await auth().resolve();

    const [chance, out] = cfg.lottery;
    if (Math.floor(Math.random() * out) + 1 <= chance) await session.getHandler().gc?.(cfg.lifetime * 60);

    const res = await next(req);

    if (req.method === 'GET' && req.route && !req.ajax() && !req.prefetch()) {
        session.setPreviousUrl(req.fullUrl());
        session.setPreviousRoute(req.routeName());
    }
    addSessionCookie(res, session, req);
    const user = auth().user();
    await session.save({
        userId: user ? (Number(user.getKey()) as number) : (auth().id() as number | null),
        ipAddress: req.ip(),
        userAgent: req.userAgent(),
    });
    return res;
};
