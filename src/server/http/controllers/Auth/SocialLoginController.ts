/**
 * App\Http\Controllers\Auth\SocialLoginController: Google and GitHub sign-in
 * (redirect, callback, Google Identity credential) and connecting or disconnecting
 * them from Settings > Security.
 *
 * A two-factor account goes to the code prompt the way PHP hands it off (session
 * `login.id`, `login.remember`, RecordAccountEvents::VIA; no challenge event, always a
 * redirect), not through Fortify's RedirectIfTwoFactorAuthenticatable response.
 */
import { sql } from 'kysely';
import { createWorkspace } from '@/server/actions/Workspaces/CreateWorkspace';
import { Auth } from '@/server/auth';
import { transaction } from '@/server/db';
import { Fortify } from '@/server/fortify/Fortify';
import { Inertia } from '@/server/http/inertia';
import { back, previousUrl, redirect as redirector } from '@/server/http/redirect';
import type { Request } from '@/server/http/Request';
import type { RedirectResponse } from '@/server/http/responses';
import { route } from '@/server/http/router';
import type { Handler } from '@/server/http/types';
import { now } from '@/server/laravel/clock';
import { config } from '@/server/laravel/config';
import { Str } from '@/server/laravel/str';
import { phpTrim } from '@/server/laravel/validation/support';
import { RecordAccountEvents } from '@/server/listeners/RecordAccountEvents';
import { report } from '@/server/log';
import { AccountEvent } from '@/server/models/AccountEvent';
import { SocialAccount } from '@/server/models/SocialAccount';
import { User } from '@/server/models/User';
import { AbstractProvider, InvalidStateException, Socialite, User as SocialiteUser, type ProviderUser } from '@/server/socialite';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { Audited } from '@/server/support/Audit/AuditCoverage';
import { googleIdToken } from '@/server/support/Auth/GoogleIdToken';
import { GoogleTeamAccess } from '@/server/support/Auth/GoogleTeamAccess';
import { SignUps } from '@/server/support/Auth/SignUps';
import { extensions } from '@/server/support/Extensions/Extensions';
import { ProviderAvatar } from '@/server/support/ProviderAvatar';
import { TeamPush } from '@/server/support/TeamPush';

export const GOOGLE_DOMAIN_HINT = 'oauth.google_hd_hint';

export const audit = { disconnect: Audited };

interface Connecting {
    provider: string;
    return?: string;
}

/** PHP `?:` (falsy: null, '', '0'). */
function elvis(value: string | null | undefined, fallback: () => string): string {
    return value === null || value === undefined || value === '' || value === '0' ? fallback() : value;
}

function providerOf(params: Record<string, unknown>): string {
    return String(params.provider ?? '');
}

function label(provider: string): string {
    return provider === 'github' ? 'GitHub' : 'Google';
}

function failed(message: string): RedirectResponse {
    return redirector().route('login').with('oauth_error', message);
}

function toSettings(connecting: Connecting, type: string, message: string): RedirectResponse {
    Inertia.flash('toast', { type, message });
    return redirector().to(connecting.return ?? route('security.edit'));
}

function backToSettings(type: string, message: string): RedirectResponse {
    return toSettings({ provider: '', return: settingsUrl() }, type, message);
}

function settingsUrl(): string {
    const previous = previousUrl();
    let host = '';
    try {
        host = new URL(previous).hostname;
    } catch {
        host = '';
    }
    const domain = String(config('app.domain') ?? '');

    return host !== '' && (host === domain || host.endsWith(`.${domain}`)) && previous.includes('/settings/security') ? previous : route('security.edit');
}

function emailVerified(provider: string, account: ProviderUser): boolean {
    if (provider !== 'google') return true;
    const raw = typeof account.getRaw === 'function' ? account.getRaw() : {};
    return (raw.email_verified ?? raw.verified_email ?? false) === true;
}

async function createUser(req: Request, account: ProviderUser, email: string): Promise<User> {
    const name = phpTrim(elvis(account.getName(), () => elvis(account.getNickname(), () => Str.before(email, '@'))));

    const user = await User.create({
        name: Str.limit(name, 255, ''),
        email,
        password: Str.random(64),
    });
    await user.forceFill({ email_verified_at: now(), dashboard_design: User.NEW_ACCOUNT_DASHBOARD }).save();

    const ext = extensions();
    await ext.signedUp(req, user);

    await createWorkspace().create(user);

    const from = await ext.signUpSource(user);
    await TeamPush.send('New signup', 'A new user signed up with a social login' + (from !== null ? ` from ${from}` : ''), TeamPush.admin('admin.users'), 'wave');

    req.session().put('celebrate_trial', true);

    return user;
}

async function signIn(req: Request, provider: string, account: ProviderUser): Promise<RedirectResponse> {
    const email = Str.lower(phpTrim(String(account.getEmail() ?? '')));
    if (email === '' || !emailVerified(provider, account)) {
        return failed(`Your ${label(provider)} account needs a verified email address.`);
    }

    const linked = await SocialAccount.query().where('provider', provider).where('provider_id', String(account.getId() ?? '')).first();
    let user: User | null = linked ? await linked.related<User | null>('user') : null;

    const existing = user ?? (await User.query().whereRaw(sql`lower(email) = ${email}`).orderBy('id').first());
    for (const hooks of extensions().signInHooks()) {
        const refused = await hooks.refuseSocialSignIn(req, existing, email);
        if (refused !== null) return failed(refused);
    }

    if (user === null) {
        if (existing !== null && existing.email_verified_at == null) {
            return failed(
                `There’s already an account with this email, but its email was never confirmed. Sign in with your password, or reset it, then connect ${label(provider)} from your settings.`,
            );
        }
        if (existing === null && !(await SignUps.allows(email, provider === 'google' ? GoogleTeamAccess.verifiedDomain(account) : null))) {
            return failed(SignUps.CLOSED);
        }

        user = await transaction(async () => {
            const created = existing ?? (await createUser(req, account, email));
            await created.socialAccounts().create({
                provider,
                provider_id: String(account.getId() ?? ''),
                email,
            });
            return created;
        });
    }

    if (user.suspended_at != null) {
        return failed(`This account has been suspended. If you think that’s a mistake, email ${String(config('mail.support.address') ?? '')}.`);
    }

    await ProviderAvatar.apply(user, account.getAvatar());

    const hd = provider === 'google' ? GoogleTeamAccess.verifiedDomain(account) : null;
    if (hd !== null) req.session().put(GoogleTeamAccess.PENDING_HD, hd);
    else req.session().forget(GoogleTeamAccess.PENDING_HD);

    if (user.hasEnabledTwoFactorAuthentication()) {
        req.session().put({ 'login.id': user.getKey(), 'login.remember': true, [RecordAccountEvents.VIA]: provider });
        return redirector().route('two-factor.login');
    }

    await Auth.login(user, true);
    await req.session().regenerate();

    return redirector().intended(Fortify.redirects('login'));
}

async function link(user: User, provider: string, account: ProviderUser, connecting: Connecting): Promise<RedirectResponse> {
    const name = label(provider);
    const existing = await SocialAccount.query().where('provider', provider).where('provider_id', String(account.getId() ?? '')).first();

    if (existing !== null && existing.user_id !== user.id) {
        return toSettings(connecting, 'error', `That ${name} account is connected to another ServerOS account.`);
    }
    if (existing === null && (await user.socialAccounts().where('provider', provider).exists())) {
        return toSettings(connecting, 'error', `You already have a ${name} account connected. Disconnect it first.`);
    }

    if (existing === null) {
        const email = Str.lower(phpTrim(String(account.getEmail() ?? '')));
        await user.socialAccounts().create({
            provider,
            provider_id: String(account.getId() ?? ''),
            email: email === '' ? null : email,
        });
        await AccountEvent.record(user, 'social.connected', { provider });
    }

    return toSettings(connecting, 'success', `${name} connected. You can sign in with it now.`);
}

export const redirect: Handler = async (req, params) => {
    const provider = providerOf(params);
    if (!SocialAccount.enabled().includes(provider)) return failed('That sign-in option isn’t available yet.');

    const driver = Socialite.driver(provider);

    const hint = req.session().pull<unknown>(GOOGLE_DOMAIN_HINT, null);
    if (provider === 'google' && typeof hint === 'string' && hint !== '' && driver instanceof AbstractProvider) {
        driver.with({ hd: hint });
    }

    return driver.redirect();
};

export const connect: Handler = async (req, params) => {
    const provider = providerOf(params);
    if (!SocialAccount.enabled().includes(provider)) return backToSettings('error', 'That sign-in option isn’t available yet.');

    req.session().put('oauth.connect', { provider, return: settingsUrl() });

    return Socialite.driver(provider).redirect();
};

export const disconnect: Handler = async (req, params) => {
    const provider = providerOf(params);
    const user = req.user<User>()!;
    const account = await user.socialAccounts().where('provider', provider).firstOrFail();
    const waysIn = (await user.socialAccounts().count()) + (user.password_set_at != null ? 1 : 0);

    if (waysIn <= 1) {
        AuditContext.nothingChanged();
        Inertia.flash('toast', { type: 'error', message: 'Set a password or connect another account first, so you can still sign in.' });
        return back();
    }

    await account.delete();
    await AccountEvent.record(user, 'social.disconnected', { provider });
    Inertia.flash('toast', { type: 'success', message: `${label(provider)} disconnected.` });

    return back();
};

export const callback: Handler = async (req, params) => {
    const provider = providerOf(params);
    if (!SocialAccount.enabled().includes(provider)) return failed('That sign-in option isn’t available yet.');

    let connecting: Connecting | null = null;
    if (req.user() !== null) {
        const pulled = req.session().pull<unknown>('oauth.connect', null);
        if (pulled === null || typeof pulled !== 'object' || Array.isArray(pulled) || ((pulled as Partial<Connecting>).provider ?? null) !== provider) {
            return redirector().intended(Fortify.redirects('login'));
        }
        connecting = pulled as Connecting;
    }

    let account: ProviderUser;
    try {
        account = await Socialite.driver(provider).user();
    } catch (e) {
        if (!(e instanceof InvalidStateException) && req.filled('code')) report(e);

        return connecting !== null
            ? toSettings(connecting, 'error', `We couldn’t connect ${label(provider)}. Try again?`)
            : failed(`We couldn’t sign you in with ${label(provider)}. Try again?`);
    }

    if (connecting !== null) return link(req.user<User>()!, provider, account, connecting);

    return signIn(req, provider, account);
};

export const credential: Handler = async (req, params) => {
    const provider = providerOf(params);
    if (!SocialAccount.googleIdentityButton()) return failed('That sign-in option isn’t available yet.');

    const token = req.input('credential');
    const claims = typeof token === 'string' ? await googleIdToken().claims(token) : null;
    if (claims === null) return failed(`We couldn’t sign you in with ${label(provider)}. Try again?`);

    const account = new SocialiteUser().setRaw(claims).map({
        id: claims.sub,
        name: claims.name ?? null,
        email: claims.email,
        avatar: claims.picture ?? null,
    });

    return signIn(req, provider, account);
};
