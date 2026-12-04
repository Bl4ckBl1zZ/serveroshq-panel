/**
 * App\Support\Auth\PasskeySignIn (app/Support/Auth/PasskeySignIn.php): whether this
 * session has shown a passkey, for workspaces that require two-factor sign-in. A
 * passkey sign-in says so, and so does confirming with a passkey later. A passkey
 * sign-in that ticked Remember me leaves a cookie bound to that remember cookie, so
 * being signed back in by it still counts.
 */
import crypto from 'node:crypto';
import { Auth } from '@/server/auth';
import { Cookie } from '@/server/http/cookies';
import type { Request } from '@/server/http/Request';
import { config } from '@/server/laravel/config';
import type { User } from '@/server/models/User';
import { GoogleTeamAccess } from './GoogleTeamAccess';

const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

function hashEquals(a: string, b: string): boolean {
    const x = Buffer.from(a);
    const y = Buffer.from(b);
    return x.length === y.length && crypto.timingSafeEqual(x, y);
}

export const PasskeySignIn = {
    VERIFIED: 'auth.passkey_verified',
    COOKIE: 'passkey_sign_in',

    verified(req: Request, user: User): boolean {
        if (!req.hasSession()) return false;
        const session = req.session();
        return session.get(GoogleTeamAccess.VIA) === 'passkey' || session.get(PasskeySignIn.VERIFIED) === user.id;
    },

    confirmed(req: Request, user: User): void {
        const current = req.user<User>();
        if (req.hasSession() && current !== null && current.id === user.id) req.session().put(PasskeySignIn.VERIFIED, user.id);
    },

    /** After a sign-in: remember a passkey one on this device, or forget an older one. */
    signedIn(user: User, method: string): void {
        const guard = Auth.guard('web');
        const recaller = Cookie.queued(guard.getRecallerName());
        const live = recaller !== null && recaller.value !== '' && (recaller.minutes ?? 0) > 0 ? recaller : null;
        const domain = config<string | null>('session.domain', null) ?? null;
        if (method !== 'passkey' || live === null) {
            Cookie.queue(Cookie.forget(PasskeySignIn.COOKIE, '/', domain));
            return;
        }
        Cookie.queue(
            Cookie.make(PasskeySignIn.COOKIE, JSON.stringify({ user: user.id, recaller: sha256(live.value) }), Math.max(1, live.minutes ?? 0), {
                path: '/',
                domain,
                httpOnly: true,
            }),
        );
    },

    /** Signed in again by remember me: carry over a passkey sign-in this device made. */
    recall(req: Request, user: User): void {
        const guard = Auth.guard('web');
        if (!guard.viaRemember() || !req.hasSession()) return;
        const recaller = req.cookie(guard.getRecallerName());
        let kept: unknown = null;
        try {
            kept = JSON.parse(String(req.cookie(PasskeySignIn.COOKIE) ?? ''));
        } catch {
            kept = null;
        }
        const k = kept as { user?: unknown; recaller?: unknown } | null;
        if (typeof recaller !== 'string' || recaller === '' || !k || typeof k !== 'object' || Array.isArray(k) || k.user !== user.id || typeof k.recaller !== 'string' || !hashEquals(k.recaller, sha256(recaller))) {
            return;
        }
        req.session().put(PasskeySignIn.VERIFIED, user.id);
    },
};
