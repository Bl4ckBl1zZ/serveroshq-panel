/**
 * App\Sso\SsoLogin (app/Sso/SsoLogin.php): signs the person in after their identity provider
 * vouched for them: a different account signed in here is signed out first (keeping where they
 * were going), the session is new, it's tracked for the provider's logout, and no remember-me
 * cookie is kept (an SSO session lasts as long as the session).
 */
import { guard } from '@/server/auth';
import { Cookie } from '@/server/http/cookies';
import type { Request } from '@/server/http/Request';
import { redirect } from '@/server/http/redirect';
import type { RedirectResponse } from '@/server/http/responses';
import { app } from '@/server/laravel/container';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import type { WorkspaceSsoConnection } from './models/WorkspaceSsoConnection';
import { SsoSession } from './SsoSession';
import { SsoSessionTracker, type SsoSessionIds } from './SsoSessionTracker';

export class SsoLogin {
    static phpClass = 'App\\Sso\\SsoLogin';

    constructor(private readonly tracker: SsoSessionTracker = SsoSessionTracker.instance()) {}

    static instance(): SsoLogin {
        return app.make<SsoLogin>(SsoLogin.phpClass, () => new SsoLogin());
    }

    async complete(req: Request, connection: WorkspaceSsoConnection, user: User, ids: SsoSessionIds): Promise<RedirectResponse> {
        const current = req.user<User>();
        if (current && current.id !== user.id) {
            const intended: unknown = req.session().get('url.intended');
            await guard('web').logout();
            await req.session().invalidate();
            req.session().regenerateToken();
            if (typeof intended === 'string') req.session().put('url.intended', intended);
        }
        req.session().put(SsoSession.PENDING, connection.id);
        await guard('web').login(user);
        await req.session().regenerate();
        await this.tracker.start(req, connection, user, ids);
        Cookie.queue(Cookie.forget(guard('web').getRecallerName()));
        const workspace = await connection.related<Workspace>('workspace');
        return redirect().intended(workspace.url());
    }
}
