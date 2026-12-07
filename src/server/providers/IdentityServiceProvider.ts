/**
 * App\Providers\IdentityServiceProvider (app/Providers/IdentityServiceProvider.php), the SSO
 * half: single sign-on's middleware, sign-in hooks, page props, rate limiters, console command
 * and schedule, registered on every new Extensions as the provider's boot() does. The routes
 * (routes/sso.php, routes/sso-workspace.php) are in the route manifest.
 */
import { Gate } from '@/server/auth/gate';
import type { Request } from '@/server/http/Request';
import type { Middleware } from '@/server/http/types';
import { Limit, RateLimiter } from '@/server/laravel/rateLimiter';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { RefreshSsoMetadata } from '@/server/sso/console/RefreshSsoMetadata';
import { EndSsoSessionsEndedElsewhere } from '@/server/sso/http/EndSsoSessionsEndedElsewhere';
import { RequireWorkspaceSso } from '@/server/sso/http/RequireWorkspaceSso';
import { WorkspaceSsoConnection } from '@/server/sso/models/WorkspaceSsoConnection';
import { SsoRequirement } from '@/server/sso/SsoRequirement';
import { SsoSignInHooks } from '@/server/sso/SsoSignInHooks';
import { SteerToSso } from '@/server/sso/SteerToSso';
import { Edition } from '@/server/support/Edition';
import { Extensions, onExtensionsBoot } from '@/server/support/Extensions/Extensions';

export class IdentityServiceProvider {
    static phpClass = 'App\Providers\IdentityServiceProvider';

    static boot(extensions: Extensions): void {
        IdentityServiceProvider.sso(extensions);
    }

    private static sso(extensions: Extensions): void {
        extensions.addMiddleware(Extensions.WORKSPACE_SIGN_IN, RequireWorkspaceSso);
        extensions.addMiddleware(Extensions.WEB, EndSsoSessionsEndedElsewhere);
        extensions.addMiddleware(Extensions.PASSWORD_SIGN_IN, SteerToSso as unknown as Middleware);
        extensions.addSignInHooks(new SsoSignInHooks());

        extensions.addPageProps('workspace/settings/Security', async (req: Request, workspace: Workspace | null) => {
            const user = req.user<User>();
            const allowed = workspace !== null && user !== null && (await Gate.forUser(user).allows('manageSettings', workspace));
            if (!allowed) return { sso: null };
            const { props } = await import('@/server/http/controllers/vendor/App/Sso/Http/WorkspaceSsoController');
            return { sso: await props(req, workspace) };
        });
        // A self-hosted install only offers SSO at sign-in once a workspace has set it up.
        extensions.addPageProps('auth/Login', async (req: Request) => ({
            ssoSteer: req.hasSession() ? (req.session().get(SsoRequirement.FLASH) ?? null) : null,
            ssoSignIn: !Edition.selfHosted() || (await WorkspaceSsoConnection.query().where('enabled', true).exists()),
        }));

        RateLimiter.for('sso-discover', (req: Request) => [Limit.perMinute(10).by('sso-discover|' + req.ip()), Limit.perDay(200).by('sso-discover-day|' + req.ip())]);
        RateLimiter.for('sso', (req: Request) => Limit.perMinute(60).by('sso|' + req.ip()));

        extensions.addCommands([RefreshSsoMetadata]);

        extensions.addSchedule((schedule) => {
            schedule.command('sso:refresh-metadata').dailyAt('04:23').withoutOverlapping();
        });
    }
}

onExtensionsBoot((extensions) => IdentityServiceProvider.boot(extensions));
