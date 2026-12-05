/**
 * The Auth facade / auth() helper (Illuminate\Auth\AuthManager with the one
 * guard this app has: 'web', a SessionGuard).
 *
 *   const user = Auth.user<User>();            // resolved by StartSession for web routes
 *   if (await Auth.attempt({ email, password }, remember)) ...
 *   await Auth.login(user, true);  await Auth.logout();
 *   await Auth.logoutAndInvalidate();          // logout + session invalidate + new CSRF token
 *   auth().id();  Auth.guard('web').viaRemember();
 *
 * Tests (Laravel's singleton guard):
 *   Auth.actingAs(user)      // every request sees `user` until one logs out
 *   Auth.forgetTestUser()    // back to sessions only
 *   Auth.lastUser()          // the guard's user after the last request (assertAuthenticated)
 *
 * One guard per request, kept in the request scope; outside a request a guard
 * without request/session is used (it only knows the test user / setUser()).
 */
import { scoped, setScoped } from '@/server/context';
import { config } from '@/server/laravel/config';
import { resolveCurrentPasswordUsing } from '@/server/laravel/validation/Validator';
import type { Request } from '@/server/http/Request';
import { GUARD_HASH, SessionGuard, testGuardState } from './SessionGuard';
import type { Authenticatable } from './UserProvider';

export { SessionGuard, Recaller, GUARD_HASH, strRandom } from './SessionGuard';
export { EloquentUserProvider, userProvider, userModel, USER_CLASS, type Authenticatable } from './UserProvider';
export * from './events';

/** `login_web_` + sha1('Illuminate\\Auth\\SessionGuard'): the session key holding the user id. */
export const SESSION_LOGIN_KEY = `login_web_${GUARD_HASH}`;
/** The remember-me cookie name. */
export const RECALLER_COOKIE = `remember_web_${GUARD_HASH}`;
/** Session key with the HMAC of the password hash (AuthenticateSession). */
export const PASSWORD_HASH_KEY = 'password_hash_web';
/** Session key RequirePassword reads. */
export const PASSWORD_CONFIRMED_AT = 'auth.password_confirmed_at';

/** Thrown for guards other than 'web' (the app defines only that one). */
export class InvalidGuardException extends Error {}

function defaultGuardName(): string {
    return scoped<string>('auth.defaultGuard') ?? config<string>('auth.defaults.guard', 'web') ?? 'web';
}

/** The guard for the current request (created on first use). */
export function guard(name: string | null = null): SessionGuard {
    const which = name ?? defaultGuardName();
    if (which !== 'web') throw new InvalidGuardException(`Auth guard [${which}] is not defined.`);
    const req = scoped<Request>('request') ?? null;
    let guards = scoped<Map<string, SessionGuard>>('auth.guards');
    if (!guards) {
        guards = new Map();
        setScoped('auth.guards', guards);
    }
    let g = guards.get(which);
    if (!g) {
        g = new SessionGuard(which, req);
        guards.set(which, g);
    }
    return g;
}

export const Auth = {
    guard,
    /** Auth::shouldUse(name): the default guard for this request. */
    shouldUse(name: string): void {
        guard(name);
        setScoped('auth.defaultGuard', name);
    },
    user<T = Authenticatable>(): T | null {
        return guard().user<T>();
    },
    /** Resolve the user from the session / remember cookie (StartSession does this for web routes). */
    resolve(): Promise<Authenticatable | null> {
        return guard().resolve();
    },
    id(): number | string | null {
        return guard().id();
    },
    check(): boolean {
        return guard().check();
    },
    guest(): boolean {
        return guard().guest();
    },
    hasUser(): boolean {
        return guard().hasUser();
    },
    viaRemember(): boolean {
        return guard().viaRemember();
    },
    setUser(user: Authenticatable): SessionGuard {
        return guard().setUser(user);
    },
    forgetUser(): SessionGuard {
        return guard().forgetUser();
    },
    attempt(credentials: Record<string, unknown> = {}, remember = false): Promise<boolean> {
        return guard().attempt(credentials, remember);
    },
    attemptWhen(credentials: Record<string, unknown>, callbacks: ((user: Authenticatable, g: SessionGuard) => unknown)[], remember = false): Promise<boolean> {
        return guard().attemptWhen(credentials, callbacks, remember);
    },
    validate(credentials: Record<string, unknown> = {}): Promise<boolean> {
        return guard().validate(credentials);
    },
    once(credentials: Record<string, unknown> = {}): Promise<boolean> {
        return guard().once(credentials);
    },
    onceUsingId(id: unknown) {
        return guard().onceUsingId(id);
    },
    login(user: Authenticatable, remember = false): Promise<void> {
        return guard().login(user, remember);
    },
    loginUsingId(id: unknown, remember = false) {
        return guard().loginUsingId(id, remember);
    },
    logout(): Promise<void> {
        return guard().logout();
    },
    logoutCurrentDevice(): Promise<void> {
        return guard().logoutCurrentDevice();
    },
    logoutOtherDevices(password: string): Promise<void> {
        return guard().logoutOtherDevices(password);
    },
    /**
     * What Fortify's logout does: guard logout, then `session()->invalidate()` and
     * `session()->regenerateToken()`.
     */
    async logoutAndInvalidate(): Promise<void> {
        await guard().logout();
        const req = scoped<Request>('request');
        if (req?.hasSession()) {
            await req.session().invalidate();
            req.session().regenerateToken();
        }
    },
    getLastAttempted(): Authenticatable | null {
        return guard().getLastAttempted();
    },

    // ------------------------------------------------------------ tests

    /** $this->actingAs($user): every later request sees this user until one logs out. */
    actingAs(user: Authenticatable | null): void {
        // The same check as SessionGuard's: outside tests nothing may sign every request in.
        if (process.env.VITEST === undefined && process.env.NODE_ENV !== 'test') {
            throw new Error('Auth.actingAs is for tests only.');
        }
        testGuardState.active = user !== null;
        testGuardState.user = user;
        testGuardState.last = user;
        const current = scoped<Map<string, SessionGuard>>('auth.guards');
        if (user && current?.has('web')) current.get('web')!.setUser(user);
    },
    forgetTestUser(): void {
        testGuardState.active = false;
        testGuardState.user = null;
        testGuardState.last = null;
    },
    /** The acting-as user, else the guard's user as of the end of the last request. */
    lastUser<T = Authenticatable>(): T | null {
        return (testGuardState.active ? testGuardState.user : testGuardState.last) as T | null;
    },
};

/** auth() helper: the default guard (`auth().user()`, `auth().check()`). */
export function auth(name: string | null = null): SessionGuard {
    return guard(name);
}

// `current_password` (Illuminate\Validation\Concerns\ValidatesAttributes::validateCurrentPassword):
// the hash of the user signed in on the guard, or null for a guest.
resolveCurrentPasswordUsing((name) => {
    const user = guard(name).user();
    const hash = user ? user.getAttribute('password') : null;
    return typeof hash === 'string' ? hash : null;
});
