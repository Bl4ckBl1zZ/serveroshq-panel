/**
 * App\Sso\SsoSignInHooks (app/Sso/SsoSignInHooks.php): single sign-on's say in signing in and
 * out. Google and GitHub sign-ins are turned away for an account a workspace steers to SSO, the
 * session remembers the connection it signed in through, a sign-out also signs out at the
 * identity provider, an SSO session meets a workspace's two-factor rule, and the connection and
 * tracked session go along to a workspace's own domain.
 */
import { Impersonation } from '@/server/http/impersonation';
import type { Request } from '@/server/http/Request';
import { Str } from '@/server/laravel/str';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { GoogleTeamAccess } from '@/server/support/Auth/GoogleTeamAccess';
import { SignInHooks } from '@/server/support/Extensions/Extensions';
import { SsoRequirement } from './SsoRequirement';
import { SsoSession } from './SsoSession';
import { SsoSessionTracker } from './SsoSessionTracker';
import { WorkspaceSso } from './WorkspaceSso';

export class SsoSignInHooks extends SignInHooks {
    static phpClass = 'App\\Sso\\SsoSignInHooks';

    override signInRoutes(): Record<string, string> {
        return {
            'sso.callback': 'sso',
            'sso.callback.connection': 'sso',
            'sso.saml.finish': 'sso',
            'sso.link.password': 'sso',
            'sso.link.code': 'sso',
            'sso.link.passkey': 'sso',
        };
    }

    override async refuseSocialSignIn(req: Request, user: User | null, email: string): Promise<string | null> {
        for (const address of [...new Set([email, Str.lower(String(user?.email ?? ''))])]) {
            if (address === '') continue;
            const steer = await SsoRequirement.steer(user, address);
            if (steer !== null) {
                await SsoRequirement.flash(req, steer, address);
                return SsoRequirement.message(steer);
            }
        }
        return null;
    }

    override signedIn(req: Request, _user: User, method: string): void {
        const session = req.session();
        const connection: unknown = session.pull(SsoSession.PENDING);
        if (method === SsoSession.VIA && typeof connection === 'number' && Number.isInteger(connection)) session.put(SsoSession.CONNECTION, connection);
        else session.forget(SsoSession.CONNECTION);
        session.forget(SsoSession.TRACKED);
    }

    override challenged(req: Request): void {
        if (req.hasSession()) req.session().forget(SsoSession.PENDING);
    }

    override async signingOut(req: Request): Promise<string | null> {
        const tracker = SsoSessionTracker.instance();
        const tracked = await tracker.current(req);
        if (tracked === null) return null;
        // The SAML and OIDC clients load only when there is a session to end at the provider.
        const { IdpLogout } = await import('./IdpLogout');
        const url = await IdpLogout.instance().urlFor(tracked);
        await tracker.forget(tracked);
        return url;
    }

    override async meetsTwoFactor(workspace: Workspace, _user: User, req: Request): Promise<boolean> {
        const connection = SsoSession.connectionId(req);
        return connection !== null && (await WorkspaceSso.signedInThrough(workspace, connection));
    }

    override async refuseWorkspace(workspace: Workspace, user: User, req: Request | null): Promise<string | null> {
        if (req === null) {
            return (await WorkspaceSso.couldSatisfy(workspace, user)) ? null : `${workspace.name} requires SSO, and this account hasn’t signed in with it there.`;
        }
        if (Impersonation.active(req)) return null;
        const via: unknown = req.hasSession() ? req.session().get(GoogleTeamAccess.VIA) : null;

        return (await WorkspaceSso.satisfies(workspace, user, typeof via === 'string' ? via : null, SsoSession.connectionId(req))) ? null : `${workspace.name} asks you to sign in with SSO.`;
    }

    override handoff(req: Request): Record<string, unknown> {
        return {
            sso: req.session().get(SsoSession.CONNECTION),
            sso_session: req.session().get(SsoSession.TRACKED),
        };
    }

    override async receiveHandoff(req: Request, carried: Record<string, unknown>, user: User): Promise<void> {
        if (typeof carried.sso === 'number' && Number.isInteger(carried.sso)) req.session().put(SsoSession.CONNECTION, carried.sso);
        if (typeof carried.sso_session === 'number' && Number.isInteger(carried.sso_session)) {
            await SsoSessionTracker.instance().carry(req, carried.sso_session, user.id);
        }
    }
}
