/**
 * Fortify's password sign-in pipeline, as FortifyServiceProvider::configureActions
 * sets it (authenticateThrough):
 *
 *   [EnsureLoginIsNotThrottled (only without the `login` limiter), CanonicalizeUsername,
 *    ...Extensions PASSWORD_SIGN_IN middleware, RedirectIfTwoFactorAuthenticatable,
 *    AttemptToAuthenticate, PrepareAuthenticatedSession]
 *
 * then LoginResponse. A step is Laravel middleware shaped: (req, next) => response.
 *
 *   return runLoginPipeline(req, () => loginResponse(req));
 *
 * `twoFactorChallengeResponse(req, user)` is the challenge hand-off other sign-ins
 * (social, passkeys) reuse: session `login.id` / `login.remember`, the
 * TwoFactorAuthenticationChallenged event, then `{two_factor: true}` or a redirect.
 */
import { Auth } from '@/server/auth';
import { userProvider, type Authenticatable } from '@/server/auth/UserProvider';
import { dispatchAuthEvent, Failed, Lockout } from '@/server/auth/events';
import { Event } from '@/server/events';
import { TwoFactorAuthenticationChallenged } from '@/server/events/framework';
import { extensionMiddleware } from '@/server/http/extensionHooks';
import { json, type HttpResponse, type ResponseLike } from '@/server/http/responses';
import { toRoute } from '@/server/http/redirect';
import type { Request } from '@/server/http/Request';
import { config } from '@/server/laravel/config';
import { __ } from '@/server/laravel/translator';
import { ValidationException } from '@/server/laravel/validation';
import { Features, Fortify, LoginRateLimiter, timebox } from './Fortify';

export type LoginStep = (req: Request, next: (req: Request) => Promise<ResponseLike>) => Promise<ResponseLike>;

/** Extensions::PASSWORD_SIGN_IN. */
export const PASSWORD_SIGN_IN = 'password-sign-in';

function failed(): ValidationException {
    return ValidationException.withMessages({ [Fortify.username()]: [__('auth.failed')] });
}

async function fireFailedEvent(req: Request, user: Authenticatable | null = null): Promise<void> {
    await dispatchAuthEvent(
        new Failed(config<string>('fortify.guard', 'web') ?? 'web', user, {
            [Fortify.username()]: req.input(Fortify.username()),
            password: req.input('password'),
        }),
    );
}

/** Laravel\Fortify\Actions\EnsureLoginIsNotThrottled (+ LockoutResponse). */
export const ensureLoginIsNotThrottled: LoginStep = async (req, next) => {
    if (!(await LoginRateLimiter.tooManyAttempts(req))) return next(req);
    await dispatchAuthEvent(new Lockout(req));
    const seconds = await LoginRateLimiter.availableIn(req);
    const e = ValidationException.withMessages({ [Fortify.username()]: [__('auth.throttle', { seconds: String(seconds), minutes: String(Math.ceil(seconds / 60)) })] });
    e.status = 429;
    throw e;
};

/** Laravel\Fortify\Actions\CanonicalizeUsername. */
export const canonicalizeUsername: LoginStep = async (req, next) => {
    const field = Fortify.username();
    if (req.has(field)) req.merge({ [field]: String(req.input(field) ?? '').toLowerCase() });
    return next(req);
};

/** The 2FA hand-off (RedirectIfTwoFactorAuthenticatable::twoFactorChallengeResponse). */
export async function twoFactorChallengeResponse(req: Request, user: Authenticatable, remember: boolean = req.boolean('remember')): Promise<HttpResponse> {
    req.session().put({ 'login.id': user.getKey(), 'login.remember': remember });
    await Event.dispatch(new TwoFactorAuthenticationChallenged(user));
    return req.wantsJson() ? json({ two_factor: true }) : toRoute('two-factor.login');
}

/** Whether a user goes through the code prompt (two_factor_secret set and, with `confirm`, confirmed). */
export function needsTwoFactorChallenge(user: Authenticatable | null): boolean {
    if (!user || !user.getAttribute('two_factor_secret')) return false;
    return Fortify.confirmsTwoFactorAuthentication() ? user.getAttribute('two_factor_confirmed_at') != null : true;
}

/** Laravel\Fortify\Actions\RedirectIfTwoFactorAuthenticatable. */
export const redirectIfTwoFactorAuthenticatable: LoginStep = async (req, next) => {
    const provider = userProvider();
    const user = await timebox(200000, async () => {
        const found = await provider.retrieveByCredentials(req.only(Fortify.username(), 'password'));
        if (!found || !(await provider.validateCredentials(found, { password: req.input('password') }))) {
            await fireFailedEvent(req, found);
            await LoginRateLimiter.increment(req);
            throw failed();
        }
        if (config<boolean>('hashing.rehash_on_login', true) !== false) await provider.rehashPasswordIfRequired(found, { password: req.input('password') });
        return found;
    });
    if (needsTwoFactorChallenge(user)) return twoFactorChallengeResponse(req, user);
    return next(req);
};

/** Laravel\Fortify\Actions\AttemptToAuthenticate. */
export const attemptToAuthenticate: LoginStep = async (req, next) => {
    if (await Auth.guard().attempt(req.only(Fortify.username(), 'password'), req.boolean('remember'))) return next(req);
    await LoginRateLimiter.increment(req);
    throw failed();
};

/** Laravel\Fortify\Actions\PrepareAuthenticatedSession. */
export const prepareAuthenticatedSession: LoginStep = async (req, next) => {
    if (req.hasSession()) await req.session().regenerate();
    await LoginRateLimiter.clear(req);
    return next(req);
};

/** FortifyServiceProvider::configureActions' authenticateThrough list. */
export function loginSteps(): LoginStep[] {
    return [
        config('fortify.limiters.login') ? null : ensureLoginIsNotThrottled,
        config('fortify.lowercase_usernames') ? canonicalizeUsername : null,
        ...(extensionMiddleware(PASSWORD_SIGN_IN) as unknown as LoginStep[]),
        Features.enabled(Features.twoFactorAuthentication()) ? redirectIfTwoFactorAuthenticatable : null,
        attemptToAuthenticate,
        prepareAuthenticatedSession,
    ].filter((s): s is LoginStep => s !== null);
}

/** (new Pipeline)->send($request)->through($steps)->then($destination). */
export function runPipeline(req: Request, steps: LoginStep[], destination: (req: Request) => Promise<ResponseLike>): Promise<ResponseLike> {
    const run = (i: number) => (r: Request): Promise<ResponseLike> => (i < steps.length ? steps[i](r, run(i + 1)) : destination(r));
    return run(0)(req);
}

export function runLoginPipeline(req: Request, destination: (req: Request) => Promise<ResponseLike>): Promise<ResponseLike> {
    return runPipeline(req, loginSteps(), destination);
}
