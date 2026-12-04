/**
 * App\Support\Admin\Impersonation ("View as"): starting a session as someone
 * (with its ImpersonationSession record and admin log entry), whether this
 * session views as someone, who the admin is, and ending it. Used by
 * AccountGuard, TrackViewAs, ImpersonationController and the shared props.
 *
 * Models are loaded lazily: they import AuditContext, which imports this module.
 */
import { now } from '@/server/laravel/clock';
import { userModel, type Authenticatable } from '@/server/auth/UserProvider';
import { Auth } from '@/server/auth';
import type { User } from '@/server/models/User';
import type { Request } from './Request';

export const IMPERSONATION_KEY = 'impersonator_id';
export const IMPERSONATION_SESSION = 'impersonation_session_id';
const RESOLVED = 'impersonation.admin';

export const Impersonation = {
    KEY: IMPERSONATION_KEY,

    /** Sign the admin in as `user`, keeping who they are and why in the session and the admin log. */
    async start(req: Request, admin: User, user: User, reason: string): Promise<void> {
        const [{ ImpersonationSession }, { AdminAction }, { AuditContext }] = await Promise.all([
            import('@/server/models/ImpersonationSession'),
            import('@/server/models/AdminAction'),
            import('@/server/support/Audit/AuditContext'),
        ]);
        const session = await ImpersonationSession.query().create({
            admin_id: admin.id,
            user_id: user.id,
            admin_name: admin.name,
            admin_email: admin.email,
            user_name: user.name,
            user_email: user.email,
            reason,
            ip: AuditContext.ip(),
            user_agent: AuditContext.userAgent(),
            started_at: now(),
            last_seen_at: now(),
        });
        await AdminAction.record(admin, 'user.impersonated', user, { reason }, session);

        await Auth.guard('web').login(user);
        await req.session().regenerate();
        req.session().forget('oauth.connect');
        req.session().put(IMPERSONATION_KEY, admin.id);
        req.session().put(IMPERSONATION_SESSION, session.id);
        req.attributes.delete(RESOLVED);
    },

    /** Back to the admin (or signed out when they're no longer one). */
    async stop(req: Request): Promise<Authenticatable | null> {
        const admin = await Impersonation.impersonator(req);
        await Impersonation.end(req, admin === null ? 'admin_revoked' : 'returned');
        req.session().forget([IMPERSONATION_KEY, IMPERSONATION_SESSION]);
        req.attributes.delete(RESOLVED);
        if (admin === null) return null;
        await Auth.guard('web').login(admin);
        await req.session().regenerate();
        return admin;
    },

    /** ImpersonationSession::finish($how) for this session's record. */
    async end(req: Request, how: string): Promise<void> {
        const id = Impersonation.sessionId(req);
        if (id === null) return;
        const { ImpersonationSession } = await import('@/server/models/ImpersonationSession');
        await (await ImpersonationSession.query().find(id))?.finish(how);
    },

    active(req: Request): boolean {
        return req.hasSession() && req.session().has(IMPERSONATION_KEY);
    },

    /** The admin behind this View as session (null when not an admin any more). */
    async impersonator(req: Request): Promise<Authenticatable | null> {
        if (!Impersonation.active(req)) return null;
        if (!req.attributes.has(RESOLVED)) {
            const admin = await userModel().query().whereKey(req.session().get(IMPERSONATION_KEY)).first();
            req.attributes.set(RESOLVED, admin && admin.getAttribute('is_admin') ? admin : null);
        }
        return (req.attributes.get(RESOLVED) as Authenticatable | null) ?? null;
    },

    sessionId(req: Request): number | null {
        if (!Impersonation.active(req)) return null;
        const id = req.session().get(IMPERSONATION_SESSION);
        return id !== null && id !== undefined && /^\d+$/.test(String(id)) ? Number(id) : null;
    },
};
