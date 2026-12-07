/**
 * App\Listeners\RecordAccountEvents (app/Listeners/RecordAccountEvents.php): the
 * account history (sign-ins, sign-outs, 2FA, passkeys, password resets) recorded as
 * AccountEvent rows, plus what a sign-in sets up: the last-used method cookie
 * (LastSignIn), Google team access (GoogleTeamAccess::signedIn) and passkey sign-in
 * state (PasskeySignIn).
 */
import { scoped } from '@/server/context';
import type { Dispatcher } from '@/server/events/Dispatcher';
import { Impersonation } from '@/server/http/impersonation';
import type { Request } from '@/server/http/Request';
import { AccountEvent } from '@/server/models/AccountEvent';
import { User } from '@/server/models/User';
import { googleTeamAccess, GoogleTeamAccess } from '@/server/support/Auth/GoogleTeamAccess';
import { PasskeySignIn } from '@/server/support/Auth/PasskeySignIn';
import { SessionCutoff } from '@/server/support/Auth/SessionCutoff';
import { extensions } from '@/server/support/Extensions/Extensions';
import { LastSignIn } from '@/server/support/LastSignIn';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Event = { user: any; passkey?: any };

function request(): Request | null {
    return scoped<Request>('request') ?? null;
}

function filled(v: unknown): boolean {
    return v !== null && v !== undefined && !(typeof v === 'string' && v.trim() === '') && !(Array.isArray(v) && v.length === 0);
}

export class RecordAccountEvents {
    static phpClass = 'App\\Listeners\\RecordAccountEvents';

    static readonly VIA = 'login.via';

    static readonly VENDOR_ROUTES: Readonly<Record<string, string>> = {
        'login.store': 'signin, signin.failed, signin.locked_out (from the login rate limiter)',
        'two-factor.login.store': 'signin, signin.failed',
        'passkey.login': 'signin',
        logout: 'signout',
        'register.store': 'account.created',
        'password.email': 'password.reset_requested',
        'password.update': 'password.reset',
        'two-factor.confirm': 'two_factor.on',
        'two-factor.disable': 'two_factor.off',
        'two-factor.regenerate-recovery-codes': 'two_factor.recovery_codes',
        'passkey.store': 'passkey.added',
        'passkey.destroy': 'passkey.removed',
        'two-factor.enable': 'nothing: it only counts once confirmed (two_factor.on)',
        'verification.send': 'nothing: sends the email again',
        'password.confirm.store': 'nothing: confirms who you are for the next step',
        'passkey.confirm': 'nothing: confirms who you are for the next step',
    };

    static readonly SIGN_IN_ROUTES: Readonly<Record<string, string>> = {
        'login.store': 'password',
        'two-factor.login.store': 'password',
        'passkey.login': 'passkey',
        'oauth.callback': 'social',
        'oauth.credential': 'social',
        'register.store': 'password',
    };

    /** RecordAccountEvents::signInMethod(): the method a route signs people in with (packages add theirs). */
    static signInMethod(route: string | null): string | null {
        if (route === null) return null;
        for (const hooks of extensions().signInHooks()) {
            const routes = hooks.signInRoutes();
            if (route in routes) return routes[route];
        }
        return RecordAccountEvents.SIGN_IN_ROUTES[route] ?? null;
    }

    /** Event::subscribe(RecordAccountEvents::class): event class -> method. */
    subscribe(_events?: Dispatcher): Record<string, string> {
        return {
            'Illuminate\\Auth\\Events\\Login': 'login',
            'Illuminate\\Auth\\Events\\Logout': 'logout',
            'Illuminate\\Auth\\Events\\CurrentDeviceLogout': 'logout',
            'Illuminate\\Auth\\Events\\Failed': 'failed',
            'Laravel\\Fortify\\Events\\TwoFactorAuthenticationFailed': 'wrongCode',
            'Laravel\\Fortify\\Events\\TwoFactorAuthenticationChallenged': 'challenged',
            'Illuminate\\Auth\\Events\\PasswordReset': 'passwordReset',
            'Illuminate\\Auth\\Events\\PasswordResetLinkSent': 'resetLinkSent',
            'Illuminate\\Auth\\Events\\Verified': 'verified',
            'Laravel\\Fortify\\Events\\TwoFactorAuthenticationConfirmed': 'twoFactorOn',
            'Laravel\\Fortify\\Events\\TwoFactorAuthenticationDisabled': 'twoFactorOff',
            'Laravel\\Fortify\\Events\\RecoveryCodesGenerated': 'recoveryCodes',
            'Laravel\\Passkeys\\Events\\PasskeyRegistered': 'passkeyAdded',
            'Laravel\\Passkeys\\Events\\PasskeyDeleted': 'passkeyRemoved',
            'Laravel\\Passkeys\\Events\\PasskeyVerified': 'passkeyVerified',
        };
    }

    async login(event: Event): Promise<void> {
        const req = request();
        if (req !== null) SessionCutoff.stamp(req);
        const route = req?.routeName() ?? null;
        let method = RecordAccountEvents.signInMethod(route);
        if (!(event.user instanceof User) || req === null) return;
        const user = event.user;
        if (method === null) {
            PasskeySignIn.recall(req, user);
            return;
        }

        let firstStep = method;
        let twoFactor = false;
        if (route === 'oauth.callback' || route === 'oauth.credential') {
            method = firstStep = String(req.routeParameter('provider', ''));
        }
        if (route === 'two-factor.login.store') {
            const via = req.hasSession() ? req.session().pull(RecordAccountEvents.VIA) : null;
            firstStep = typeof via === 'string' ? via : 'password';
            method = filled(req.input('recovery_code')) ? 'recovery_code' : firstStep;
            twoFactor = method !== 'recovery_code';
        }

        LastSignIn.remember(method);

        await googleTeamAccess().signedIn(req, user, firstStep);
        PasskeySignIn.signedIn(user, firstStep);

        if (user.wasRecentlyCreated) await AccountEvent.record(user, 'account.created', {}, method);
        else await AccountEvent.record(user, 'signin', twoFactor ? { two_factor: true } : {}, method);
    }

    async challenged(_event: Event): Promise<void> {
        const req = request();
        if (req?.hasSession()) {
            req.session().forget([RecordAccountEvents.VIA, GoogleTeamAccess.PENDING_HD]);
            for (const hooks of extensions().signInHooks()) await hooks.challenged(req);
        }
    }

    async logout(event: Event): Promise<void> {
        const req = request();
        if (event.user instanceof User && req !== null && req.routeName() === 'logout' && !Impersonation.active(req)) {
            await AccountEvent.record(event.user, 'signout');
        }
    }

    async failed(event: Event): Promise<void> {
        if (event.user instanceof User) await AccountEvent.record(event.user, 'signin.failed', { reason: 'password' });
    }

    async wrongCode(event: Event): Promise<void> {
        await AccountEvent.record(event.user, 'signin.failed', { reason: 'code' });
    }

    async passwordReset(event: Event): Promise<void> {
        if (event.user instanceof User) await AccountEvent.record(event.user, 'password.reset');
    }

    async resetLinkSent(event: Event): Promise<void> {
        if (event.user instanceof User && request()?.routeName() === 'password.email') await AccountEvent.record(event.user, 'password.reset_requested');
    }

    async verified(event: Event): Promise<void> {
        if (event.user instanceof User) await AccountEvent.record(event.user, 'email.verified');
    }

    async twoFactorOn(event: Event): Promise<void> {
        await AccountEvent.record(event.user, 'two_factor.on');
    }

    async twoFactorOff(event: Event): Promise<void> {
        const previous = (event.user as User).getPrevious();
        if (previous.two_factor_confirmed_at !== null && previous.two_factor_confirmed_at !== undefined) await AccountEvent.record(event.user, 'two_factor.off');
    }

    async recoveryCodes(event: Event): Promise<void> {
        await AccountEvent.record(event.user, 'two_factor.recovery_codes');
    }

    async passkeyVerified(event: Event): Promise<void> {
        const req = request();
        if (event.user instanceof User && req !== null) PasskeySignIn.confirmed(req, event.user);
    }

    async passkeyAdded(event: Event): Promise<void> {
        if (event.user instanceof User) await AccountEvent.record(event.user, 'passkey.added', { name: event.passkey?.name });
    }

    async passkeyRemoved(event: Event): Promise<void> {
        if (event.user instanceof User) await AccountEvent.record(event.user, 'passkey.removed', { name: event.passkey?.name });
    }
}

export const RECORD_ACCOUNT_EVENT_METHODS = [
    'login',
    'challenged',
    'logout',
    'failed',
    'wrongCode',
    'passwordReset',
    'resetLinkSent',
    'verified',
    'twoFactorOn',
    'twoFactorOff',
    'recoveryCodes',
    'passkeyVerified',
    'passkeyAdded',
    'passkeyRemoved',
] as const;
