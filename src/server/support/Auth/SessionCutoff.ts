/**
 * App\Support\Auth\SessionCutoff (app/Support/Auth/SessionCutoff.php): signing an account out
 * everywhere deletes its session rows, which only works where sessions are rows. So every
 * session also notes when it signed in, and one that signed in before the account was last
 * signed out everywhere is turned away.
 */
import type { Request } from '@/server/http/Request';
import type { User } from '@/server/models/User';

export class SessionCutoff {
    static phpClass = 'App\\Support\\Auth\\SessionCutoff';

    static readonly SIGNED_IN_AT = 'auth.signed_in_at';

    /** floor(microtime(true) * 1_000_000): microseconds since the epoch. */
    static now(): number {
        return Math.floor((performance.timeOrigin + performance.now()) * 1000);
    }

    static stamp(req: Request): void {
        if (req.hasSession()) req.session().put(SessionCutoff.SIGNED_IN_AT, SessionCutoff.now());
    }

    static ended(req: Request, user: User): boolean {
        const endedAt = user.sessions_ended_at;
        if (endedAt === null || endedAt === undefined || !req.hasSession()) return false;
        const at: unknown = req.session().get(SessionCutoff.SIGNED_IN_AT);

        return typeof at !== 'number' || !Number.isInteger(at) || at <= Number(endedAt);
    }
}
