/**
 * App\Sso\Http\SsoLinkController (app/Sso/Http/SsoLinkController.php): an SSO sign-in for an
 * account that has a way in of its own (SsoLinkRequired) links only once that account proves
 * itself: its password (and two-factor code, or a recovery code), or a passkey. Five wrong tries
 * lock it for ten minutes, and the pending link lasts ten minutes.
 *
 * show:           sso.link, `auth/SsoLink`.
 * password:       sso.link.password.
 * code:           sso.link.code.
 * passkeyOptions: sso.link.passkey-options.
 * passkey:        sso.link.passkey.
 */
import { twoFactorProvider } from '@/server/fortify/TwoFactorAuthenticationProvider';
import { inertia } from '@/server/http/inertia';
import { redirect } from '@/server/http/redirect';
import type { Request } from '@/server/http/Request';
import { json, type RedirectResponse } from '@/server/http/responses';
import { route } from '@/server/http/router';
import type { Handler } from '@/server/http/types';
import { now } from '@/server/laravel/clock';
import { decrypt } from '@/server/laravel/encrypter';
import { Hash } from '@/server/laravel/hash';
import { RateLimiter } from '@/server/laravel/rateLimiter';
import { __ } from '@/server/laravel/translator';
import { ValidationException } from '@/server/laravel/validation';
import { AccountEvent } from '@/server/models/AccountEvent';
import { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { GenerateVerificationOptions } from '@/server/passkeys/Actions/GenerateVerificationOptions';
import { resolveVerifyPasskey } from '@/server/passkeys/Actions/VerifyPasskey';
import { resolvePasskeyVerificationRequest } from '@/server/passkeys/Http/Requests';
import { WebAuthn } from '@/server/passkeys/WebAuthn';
import { WorkspaceSsoConnection } from '@/server/sso/models/WorkspaceSsoConnection';
import { SsoException } from '@/server/sso/SsoException';
import { SsoLogin } from '@/server/sso/SsoLogin';
import { SsoProfile } from '@/server/sso/SsoProfile';
import { hashEquals } from '@/server/sso/SsoSession';
import type { SsoSessionIds } from '@/server/sso/SsoSessionTracker';
import { SsoSignIn } from '@/server/sso/SsoSignIn';

const PENDING = 'sso.link';
const SECONDS = 600;
const TRIES = 5;

interface Pending {
    connection: WorkspaceSsoConnection;
    user: User;
    profile: SsoProfile;
    ids: SsoSessionIds;
    stage: 'password' | 'code';
}

function linkUrl(): string {
    return WorkspaceSsoConnection.rootUrl(route('sso.link', {}, false));
}

function loginUrl(): string {
    return WorkspaceSsoConnection.rootUrl(route('login', {}, false));
}

/** SsoLinkController::begin(): keep the sign-in waiting for the account to prove itself. */
export function begin(req: Request, connection: WorkspaceSsoConnection, profile: SsoProfile, user: User, ids: SsoSessionIds): void {
    req.session().put(PENDING, {
        connection: connection.id,
        user: user.id,
        profile: { subject: profile.subject, email: profile.email, name: profile.name, groups: profile.groups },
        ids,
        at: now().getTimestamp(),
        stage: 'password',
    });
}

export const show: Handler = async (req: Request) => {
    const pending = await pendingLink(req);
    if (pending === null) return expired();

    return inertia('auth/SsoLink', {
        email: pending.user.email,
        workspace: (await pending.connection.related<Workspace>('workspace')).name,
        connection: pending.connection.name,
        stage: pending.stage,
    }).toResponse(req);
};

export const password: Handler = async (req: Request) => {
    const pending = await pendingLink(req);
    if (pending === null) return expired();
    const given = String((await req.validate({ password: ['required', 'string', 'max:1000'] })).password);
    const user = pending.user;
    await throttle(user, 'password');

    if (user.password_set_at === null || user.password_set_at === undefined || !(await Hash.check(given, String(user.password ?? '')))) {
        await wrong(user, 'password');

        throw ValidationException.withMessages({ password: __('That password isn’t right.') });
    }
    await RateLimiter.clear(key(user));

    if (user.hasEnabledTwoFactorAuthentication()) {
        req.session().put(PENDING + '.stage', 'code');

        return redirect().to(linkUrl());
    }

    return finish(req, pending, 'password');
};

export const code: Handler = async (req: Request) => {
    const pending = await pendingLink(req);
    if (pending === null) return expired();
    const user = pending.user;
    if (pending.stage !== 'code' || !user.hasEnabledTwoFactorAuthentication()) {
        return redirect().to(linkUrl());
    }
    const data = await req.validate({
        code: ['nullable', 'string', 'max:20'],
        recovery_code: ['nullable', 'string', 'max:100'],
    });
    const filled = (value: unknown): boolean => value !== null && value !== undefined && String(value).trim() !== '';
    const field = filled(data.recovery_code) ? 'recovery_code' : 'code';
    await throttle(user, field);

    if (field === 'recovery_code') {
        const recovery = user.recoveryCodes().find((candidate) => hashEquals(candidate, String(data.recovery_code)));
        if (typeof recovery !== 'string') {
            await wrong(user, 'code');

            throw ValidationException.withMessages({ recovery_code: __('That recovery code isn’t right.') });
        }
        await user.replaceRecoveryCode(recovery);
    } else if (!filled(data.code) || !(await twoFactorProvider().verify(String(decrypt(String(user.two_factor_secret ?? ''))), String(data.code)))) {
        await wrong(user, 'code');

        throw ValidationException.withMessages({ code: __('That code isn’t right.') });
    }
    await RateLimiter.clear(key(user));

    return finish(req, pending, field === 'recovery_code' ? 'recovery_code' : 'password_and_code');
};

export const passkeyOptions: Handler = async (req: Request) => {
    if ((await pendingLink(req)) === null) {
        return json({ message: __('That sign-in expired. Start again.') }, 419);
    }
    const options = await new GenerateVerificationOptions().__invoke();
    req.session().put('passkey.verification_options', WebAuthn.toJson(options));

    return json({ options: WebAuthn.toBrowserArray(options) });
};

export const passkey: Handler = async (req: Request) => {
    const pending = await pendingLink(req);
    if (pending === null) {
        // expired(): PHP's ->with() flashes at once, so the message waits on the sign-in page.
        req.session().flash('oauth_error', __('That sign-in expired. Start again.'));

        return json({ redirect: loginUrl() });
    }
    const request = await resolvePasskeyVerificationRequest(req);
    const user = pending.user;
    await throttle(user, 'credential');
    try {
        await resolveVerifyPasskey().__invoke(request.credential(), request.verificationOptions(), user);
    } catch (e) {
        if (e instanceof ValidationException) await wrong(user, 'passkey');
        throw e;
    }
    await RateLimiter.clear(key(user));

    const response = await finish(req, pending, 'passkey');

    return json({ redirect: response.getTargetUrl() });
};

async function finish(req: Request, pending: Pending, proof: string): Promise<RedirectResponse> {
    req.session().forget(PENDING);
    let user: User;
    try {
        user = await SsoSignIn.instance().link(pending.connection, pending.profile, pending.user, proof);
    } catch (e) {
        if (!(e instanceof SsoException)) throw e;
        return redirect().to(loginUrl()).with('oauth_error', e.message);
    }

    return SsoLogin.instance().complete(req, pending.connection, user, pending.ids);
}

async function pendingLink(req: Request): Promise<Pending | null> {
    const pending: unknown = req.session().get(PENDING);
    if (pending === null || typeof pending !== 'object' || Array.isArray(pending) || Math.trunc(Number((pending as Record<string, unknown>).at ?? 0)) < now().getTimestamp() - SECONDS) {
        req.session().forget(PENDING);

        return null;
    }
    const fields = pending as Record<string, unknown>;
    const connection = await WorkspaceSsoConnection.query().whereKey(fields.connection ?? 0).with('workspace').first();
    const user = await User.query().whereKey(fields.user ?? 0).first();
    const profile = fields.profile !== null && typeof fields.profile === 'object' && !Array.isArray(fields.profile) ? (fields.profile as Record<string, unknown>) : null;
    if (connection === null || user === null || profile === null) {
        req.session().forget(PENDING);

        return null;
    }

    return {
        connection,
        user,
        profile: new SsoProfile(String(profile.subject ?? ''), String(profile.email ?? ''), typeof profile.name === 'string' ? profile.name : null, Array.isArray(profile.groups) ? profile.groups.map(String) : []),
        ids: fields.ids !== null && typeof fields.ids === 'object' && !Array.isArray(fields.ids) ? (fields.ids as SsoSessionIds) : {},
        stage: fields.stage === 'code' ? 'code' : 'password',
    };
}

async function throttle(user: User, field: string): Promise<void> {
    if (await RateLimiter.tooManyAttempts(key(user), TRIES)) {
        throw ValidationException.withMessages({
            [field]: __('Too many tries. Wait :minutes minutes and try again.', {
                minutes: Math.max(1, Math.ceil((await RateLimiter.availableIn(key(user))) / 60)),
            }),
        });
    }
}

async function wrong(user: User, reason: string): Promise<void> {
    await RateLimiter.hit(key(user), SECONDS);
    if (reason !== 'passkey') {
        await AccountEvent.record(user, 'signin.failed', { reason, via: 'sso_link' });
    }
}

function key(user: User): string {
    return 'sso-link|' + user.id;
}

function expired(): RedirectResponse {
    return redirect().to(loginUrl()).with('oauth_error', __('That sign-in expired. Start again.'));
}

