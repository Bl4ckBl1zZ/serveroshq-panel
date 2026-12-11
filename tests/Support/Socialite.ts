/**
 * Test doubles for the social sign-in tests:
 *
 *   socialiteReturns('google', user)                 // Mockery: Factory->driver('google') returns a Provider whose user() returns `user`
 *   socialiteDriver('google', { user: () => { throw new Error('x'); }, redirect: () => redirect('https://...') })
 *   Exceptions.fake(); Exceptions.assertReported(Error); Exceptions.assertNothingReported();
 *   signJwt(claims, privateKey, 'RS256', kid)         // firebase/php-jwt JWT::encode
 *   await logout()                                    // auth()->logout() between requests in a test
 */
import crypto from 'node:crypto';
import { Auth } from '@/server/auth';
import type { RedirectResponse } from '@/server/http/responses';
import { reportUsing } from '@/server/log';
import { Socialite, type Factory, type Provider, type ProviderUser } from '@/server/socialite';
import { urlsafeB64Encode } from '@/server/support/Auth/Jwt';
import { registerHarnessReset } from '@tests/harness';

export interface DriverDouble {
    user?: () => ProviderUser | Promise<ProviderUser>;
    redirect?: () => RedirectResponse;
}

/** Mockery::mock(Provider::class) + Mockery::mock(Factory::class)->shouldReceive('driver')->with($provider), then Socialite::swap. */
export function socialiteDriver(provider: string, double: DriverDouble): void {
    const driver = {
        user: async () => {
            if (!double.user) throw new Error('Mockery: Provider::user() was not expected to be called.');
            return double.user();
        },
        redirect: () => {
            if (!double.redirect) throw new Error('Mockery: Provider::redirect() was not expected to be called.');
            return double.redirect();
        },
    } as unknown as Provider;
    const factory: Factory = {
        driver(name?: string | null) {
            if (name !== provider) throw new Error(`Mockery: No matching handler found for Factory::driver('${String(name)}').`);
            return driver;
        },
    };
    Socialite.swap(factory);
}

/** returnsFrom($provider, $user): the driver's user() returns `user`. */
export function socialiteReturns(provider: string, user: ProviderUser): void {
    socialiteDriver(provider, { user: () => user });
}

/** Illuminate\Support\Facades\Exceptions::fake(): records what report() is given. */
let reported: unknown[] | null = null;
let unhook: (() => void) | null = null;
registerHarnessReset(() => {
    unhook?.();
    unhook = null;
    reported = null;
});

export const Exceptions = {
    fake(): void {
        unhook?.();
        reported = [];
        unhook = reportUsing((e) => void reported?.push(e));
    },
    /** `matches` narrows it further, like Exceptions::assertReported(fn (E $e) => ...). */
    assertReported(type: abstract new (...args: never[]) => unknown, matches: (e: unknown) => boolean = () => true): void {
        if (reported === null) throw new Error('Exceptions::fake() was not called.');
        if (!reported.some((e) => e instanceof type && matches(e))) throw new Error(`The expected [${type.name}] exception was not reported.`);
    },
    assertNothingReported(): void {
        if (reported === null) throw new Error('Exceptions::fake() was not called.');
        if (reported.length > 0) throw new Error(`The following exceptions were reported: ${reported.map((e) => (e instanceof Error ? e.constructor.name : String(e))).join(', ')}.`);
    },
};

/** JWT::encode($payload, $key, 'RS256', $kid). */
export function signJwt(payload: Record<string, unknown>, key: crypto.KeyObject, kid: string | null = null): string {
    const header: Record<string, unknown> = { typ: 'JWT', alg: 'RS256' };
    if (kid !== null) header.kid = kid;
    const signing = `${urlsafeB64Encode(JSON.stringify(header))}.${urlsafeB64Encode(JSON.stringify(payload))}`;
    return `${signing}.${urlsafeB64Encode(crypto.sign('sha256', Buffer.from(signing), key))}`;
}

/**
 * auth()->logout() in a test, between requests: the guard forgets the user and the
 * test's session loses the login (Laravel's test app keeps one guard and session).
 */
export async function logout(): Promise<void> {
    // auth()->logout() in the test: the guard shares the test's session Store, like Laravel's.
    await Auth.logout();
}
