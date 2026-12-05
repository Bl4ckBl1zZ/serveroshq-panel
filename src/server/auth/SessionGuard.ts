/**
 * Illuminate\Auth\SessionGuard (guard 'web').
 *
 * Session key `login_web_<sha1(SessionGuard::class)>`, remember-me cookie
 * `remember_web_<same sha1>` = `id|remember_token|hmac_sha256(password_hash, APP_KEY string)`
 * (encrypted by EncryptCookies), `password_hash_web` in the session: all as Laravel 13.
 *
 * PHP resolves the user lazily inside the synchronous `user()`. Here the database
 * is async, so `resolve()` does that work once per request (StartSession calls it
 * right after the session starts) and `user()` / `id()` / `check()` are synchronous
 * reads of the result.
 */
import crypto from 'node:crypto';
import { config } from '@/server/laravel/config';
import { app } from '@/server/laravel/container';
import { nowMs } from '@/server/laravel/clockState';
import { cookieJar, FOREVER_MINUTES } from '@/server/http/cookies';
import type { Request } from '@/server/http/Request';
import type { Session } from '@/server/http/session';
import {
    Attempting,
    Authenticated,
    CurrentDeviceLogout,
    dispatchAuthEvent,
    Failed,
    Login,
    Logout,
    OtherDeviceLogout,
    Validated,
    type AuthEvent,
} from './events';
import { userProvider, type Authenticatable, type EloquentUserProvider } from './UserProvider';

export const GUARD_HASH = crypto.createHash('sha1').update('Illuminate\\Auth\\SessionGuard').digest('hex');

/** Random string like Str::random (alphanumeric). */
export function strRandom(length: number): string {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    let out = '';
    while (out.length < length) {
        for (const b of crypto.randomBytes(length)) {
            // Rejection sampling keeps the distribution uniform.
            if (b < 248 && out.length < length) out += chars[b % 62];
        }
    }
    return out;
}

/** Recaller cookie value: id|token|hash. */
export class Recaller {
    constructor(readonly recaller: string) {}
    id(): string {
        return this.recaller.split('|')[0];
    }
    token(): string {
        return this.recaller.split('|')[1] ?? '';
    }
    hash(): string {
        return this.recaller.split('|')[2] ?? '';
    }
    valid(): boolean {
        if (!this.recaller.includes('|')) return false;
        const segments = this.recaller.split('|');
        return segments.length >= 3 && segments[0].trim() !== '' && segments[1].trim() !== '';
    }
}

/**
 * Shared state that makes the guard behave like Laravel's singleton guard in
 * tests (`$this->actingAs($user)`): set with Auth.actingAs, read by every guard
 * until a request logs out.
 */
export interface TestGuardState {
    active: boolean;
    user: Authenticatable | null;
    /** The guard's user as of the last change in any request (assertAuthenticated...). */
    last: Authenticatable | null;
}
const globalKey = Symbol.for('serveros.auth.testState');
const g = globalThis as unknown as Record<symbol, TestGuardState>;
export const testGuardState: TestGuardState = (g[globalKey] ??= { active: false, user: null, last: null });

/** Under Vitest. Outside it the guard never reads or writes `testGuardState`. */
function runningTests(): boolean {
    return process.env.VITEST !== undefined || process.env.NODE_ENV === 'test';
}

function fire(event: AuthEvent): Promise<void> {
    return dispatchAuthEvent(event);
}

/** Illuminate\Support\Timebox: failing paths take at least `microseconds`, thrown or not. */
async function timebox<T>(microseconds: number, fn: (box: { returnEarly(): void }) => Promise<T>): Promise<T> {
    const start = performance.now();
    let early = false;
    let result: T | undefined;
    let error: unknown = null;
    let threw = false;
    try {
        result = await fn({ returnEarly: () => void (early = true) });
    } catch (e) {
        threw = true;
        error = e;
    }
    const remaining = microseconds / 1000 - (performance.now() - start);
    if (!early && remaining > 0) await new Promise((r) => setTimeout(r, remaining));
    if (threw) throw error;
    return result as T;
}

export class SessionGuard {
    protected currentUser: Authenticatable | null = null;
    protected loggedOut = false;
    protected recallAttempted = false;
    protected resolved = false;
    protected viaRememberCookie = false;
    protected lastAttemptedUser: Authenticatable | null = null;

    constructor(
        readonly name: string,
        protected readonly request: Request | null,
        protected readonly provider: EloquentUserProvider = userProvider(),
    ) {
        if (testGuardState.active && runningTests()) {
            this.currentUser = testGuardState.user;
            this.resolved = testGuardState.user !== null;
        }
    }

    // ------------------------------------------------------------ names

    getName(): string {
        return `login_${this.name}_${GUARD_HASH}`;
    }

    getRecallerName(): string {
        return `remember_${this.name}_${GUARD_HASH}`;
    }

    protected session(): Session | null {
        if (this.request?.hasSession()) return this.request.session();
        // Outside a request (a test calling auth()->logout()): Laravel's guard shares the one session Store.
        return this.request === null && app.bound('session.store') ? app.make<Session>('session.store') : null;
    }

    // ------------------------------------------------------------ user

    /**
     * SessionGuard::user(): the session's login id, else the remember-me cookie.
     * Idempotent: later calls return the resolved user.
     */
    async resolve(): Promise<Authenticatable | null> {
        if (this.loggedOut) return null;
        if (this.currentUser !== null || this.resolved) return this.currentUser;
        this.resolved = true;
        const session = this.session();
        const id = session?.get(this.getName());
        if (id !== undefined && id !== null) {
            this.currentUser = await this.provider.retrieveById(id);
            if (this.currentUser) {
                this.remember();
                await fire(new Authenticated(this.name, this.currentUser));
            }
        }
        const recaller = this.recaller();
        if (this.currentUser === null && recaller !== null && session) {
            this.currentUser = await this.userFromRecaller(recaller);
            if (this.currentUser) {
                await this.updateSession(this.currentUser.getKey());
                this.remember();
                await fire(new Login(this.name, this.currentUser, true));
            }
        }
        this.remember();
        return this.currentUser;
    }

    /** The resolved user (call `resolve()` first outside the web middleware). */
    user<T = Authenticatable>(): T | null {
        if (this.loggedOut) return null;
        return this.currentUser as T | null;
    }

    id(): number | string | null {
        if (this.loggedOut) return null;
        if (this.currentUser) return this.currentUser.getKey() as number;
        return (this.session()?.get<number | string | null>(this.getName(), null) ?? null) as number | string | null;
    }

    check(): boolean {
        return this.user() !== null;
    }

    guest(): boolean {
        return !this.check();
    }

    hasUser(): boolean {
        return this.currentUser !== null;
    }

    viaRemember(): boolean {
        return this.viaRememberCookie;
    }

    getLastAttempted(): Authenticatable | null {
        return this.lastAttemptedUser;
    }

    protected async userFromRecaller(recaller: Recaller): Promise<Authenticatable | null> {
        if (!recaller.valid() || this.recallAttempted) return null;
        this.recallAttempted = true;
        const user = await this.provider.retrieveByToken(recaller.id(), recaller.token());
        this.viaRememberCookie = user !== null;
        if (!user) return null;
        const password = user.getAttribute('password');
        if (typeof password !== 'string') return null;
        const hash = recaller.hash();
        return safeEquals(this.hashPasswordForCookie(password), hash) || safeEquals(password, hash) ? user : null;
    }

    protected recaller(): Recaller | null {
        const value = this.request?.cookie(this.getRecallerName());
        return value ? new Recaller(value) : null;
    }

    /** Set the user for this request (fires Authenticated). */
    setUser(user: Authenticatable): this {
        this.currentUser = user;
        this.loggedOut = false;
        this.resolved = true;
        this.remember();
        void fire(new Authenticated(this.name, user)).catch((e) => console.error(e));
        return this;
    }

    forgetUser(): this {
        this.currentUser = null;
        this.remember();
        return this;
    }

    /** Keep the test singleton state and `lastUser` in step with this guard. */
    protected remember(): void {
        if (!runningTests()) return;
        testGuardState.last = this.loggedOut ? null : this.currentUser;
        if (testGuardState.active) testGuardState.user = this.loggedOut ? null : this.currentUser;
    }

    /** A logout ends `Auth.actingAs` for later requests (tests only). */
    protected forgetTestUser(): void {
        if (runningTests()) {
            testGuardState.active = false;
            testGuardState.user = null;
        }
        this.remember();
    }

    // ------------------------------------------------------------ credentials

    async validate(credentials: Record<string, unknown> = {}): Promise<boolean> {
        return timebox(this.timeboxDuration(), async (box) => {
            this.lastAttemptedUser = await this.provider.retrieveByCredentials(credentials);
            const ok = await this.hasValidCredentials(this.lastAttemptedUser, credentials);
            if (ok) box.returnEarly();
            return ok;
        });
    }

    async attempt(credentials: Record<string, unknown> = {}, remember = false): Promise<boolean> {
        return this.attemptWhen(credentials, [], remember);
    }

    /** attempt() with extra checks on the found user (`fn(user) => bool`). */
    async attemptWhen(credentials: Record<string, unknown> = {}, callbacks: ((user: Authenticatable, guard: SessionGuard) => unknown)[] = [], remember = false): Promise<boolean> {
        return timebox(this.timeboxDuration(), async (box) => {
            await fire(new Attempting(this.name, credentials, remember));
            const user = await this.provider.retrieveByCredentials(credentials);
            this.lastAttemptedUser = user;
            if ((await this.hasValidCredentials(user, credentials)) && (await this.shouldLogin(callbacks, user!))) {
                await this.rehashPasswordIfRequired(user!, credentials);
                await this.login(user!, remember);
                box.returnEarly();
                return true;
            }
            await fire(new Failed(this.name, user, credentials));
            return false;
        });
    }

    /** Log in for this request only (no session, no cookie). */
    async once(credentials: Record<string, unknown> = {}): Promise<boolean> {
        await fire(new Attempting(this.name, credentials, false));
        if (await this.validate(credentials)) {
            await this.rehashPasswordIfRequired(this.lastAttemptedUser!, credentials);
            this.setUser(this.lastAttemptedUser!);
            return true;
        }
        await fire(new Failed(this.name, this.lastAttemptedUser, credentials));
        return false;
    }

    async onceUsingId(id: unknown): Promise<Authenticatable | false> {
        const user = await this.provider.retrieveById(id);
        if (!user) return false;
        this.setUser(user);
        return user;
    }

    protected async hasValidCredentials(user: Authenticatable | null, credentials: Record<string, unknown>): Promise<boolean> {
        const ok = user !== null && (await this.provider.validateCredentials(user, credentials));
        if (ok) await fire(new Validated(this.name, user));
        return ok;
    }

    protected async shouldLogin(callbacks: ((user: Authenticatable, guard: SessionGuard) => unknown)[], user: Authenticatable): Promise<boolean> {
        for (const cb of callbacks) if (!(await cb(user, this))) return false;
        return true;
    }

    protected async rehashPasswordIfRequired(user: Authenticatable, credentials: Record<string, unknown>): Promise<void> {
        if (config<boolean>('hashing.rehash_on_login', true) !== false) await this.provider.rehashPasswordIfRequired(user, credentials);
    }

    protected timeboxDuration(): number {
        return Number(config('auth.timebox_duration', 200000));
    }

    // ------------------------------------------------------------ login / logout

    async loginUsingId(id: unknown, remember = false): Promise<Authenticatable | false> {
        const user = await this.provider.retrieveById(id);
        if (!user) return false;
        await this.login(user, remember);
        return user;
    }

    async login(user: Authenticatable, remember = false): Promise<void> {
        await this.updateSession(user.getKey());
        const password = user.getAttribute('password');
        if (typeof password === 'string' && password !== '') {
            this.session()?.put(`password_hash_${this.name}`, this.hashPasswordForCookie(password));
        }
        if (remember) {
            await this.ensureRememberTokenIsSet(user);
            this.queueRecallerCookie(user);
        }
        await fire(new Login(this.name, user, remember));
        this.setUser(user);
    }

    protected async updateSession(id: unknown): Promise<void> {
        const session = this.session();
        if (!session) return;
        session.put(this.getName(), id);
        await session.regenerate(true);
    }

    protected async ensureRememberTokenIsSet(user: Authenticatable): Promise<void> {
        const token = user.getAttribute('remember_token');
        if (typeof token !== 'string' || token === '') await this.cycleRememberToken(user);
    }

    protected queueRecallerCookie(user: Authenticatable): void {
        const value = `${String(user.getKey())}|${String(user.getAttribute('remember_token'))}|${this.hashPasswordForCookie(String(user.getAttribute('password') ?? ''))}`;
        cookieJar().queue(cookieJar().make(this.getRecallerName(), value, FOREVER_MINUTES));
    }

    /** hash_hmac('sha256', $passwordHash, config('app.key')). */
    hashPasswordForCookie(passwordHash: string): string {
        const key = config<string | null>('app.key') ?? 'base-key-for-password-hash-mac';
        return crypto.createHmac('sha256', key).update(passwordHash ?? '', 'utf8').digest('hex');
    }

    protected async cycleRememberToken(user: Authenticatable): Promise<void> {
        await this.provider.updateRememberToken(user, strRandom(60));
    }

    /** SessionGuard::logout: forget the user, the session key and the cookie; rotate the remember token. */
    async logout(): Promise<void> {
        const user = this.user();
        this.clearUserDataFromStorage();
        if (user !== null) {
            const token = user.getAttribute('remember_token');
            if (typeof token === 'string' && token !== '') await this.cycleRememberToken(user);
        }
        await fire(new Logout(this.name, user));
        this.currentUser = null;
        this.loggedOut = true;
        this.forgetTestUser();
    }

    /** Logout without rotating the remember token (other devices stay signed in). */
    async logoutCurrentDevice(): Promise<void> {
        const user = this.user();
        this.clearUserDataFromStorage();
        await fire(new CurrentDeviceLogout(this.name, user));
        this.currentUser = null;
        this.loggedOut = true;
        this.forgetTestUser();
    }

    /** Re-hash the password (so other sessions' password_hash no longer match) and refresh our cookie. */
    async logoutOtherDevices(password: string): Promise<void> {
        const user = this.user();
        if (!user) return;
        const { Hash } = await import('@/server/laravel/hash');
        if (!(await Hash.check(password, user.getAttribute('password') as string))) {
            throw new Error('The given password does not match the current password.');
        }
        await this.provider.rehashPasswordIfRequired(user, { password }, true);
        if (this.recaller() || cookieJar().hasQueued(this.getRecallerName())) this.queueRecallerCookie(user);
        await fire(new OtherDeviceLogout(this.name, user));
    }

    protected clearUserDataFromStorage(): void {
        this.session()?.forget(this.getName());
        cookieJar().unqueue(this.getRecallerName());
        if (this.recaller() !== null) cookieJar().queue(cookieJar().forget(this.getRecallerName()));
    }

    /** `auth.password_confirmed_at` (RequirePassword) as a unix time, or 0. */
    passwordConfirmedAt(): number {
        return Number(this.session()?.get('auth.password_confirmed_at', 0) ?? 0);
    }

    /** Session::passwordConfirmed(): stamp now. */
    confirmPassword(): void {
        this.session()?.put('auth.password_confirmed_at', Math.floor(nowMs() / 1000));
    }
}

function safeEquals(a: string, b: string): boolean {
    const x = Buffer.from(a);
    const y = Buffer.from(b);
    return x.length === y.length && crypto.timingSafeEqual(x, y);
}
