/**
 * tests/Feature/Auth/LastSignInTest.php
 */
import { beforeEach, expect, test } from 'vitest';
import { Auth } from '@/server/auth';
import { TWO_FACTOR_PROVIDER, type TwoFactorAuthenticationProviderContract } from '@/server/fortify/TwoFactorAuthenticationProvider';
import { Cookie, cookieJar } from '@/server/http/cookies';
import { app } from '@/server/laravel/container';
import { decryptString } from '@/server/laravel/encrypter';
import { User as ProviderUser } from '@/server/socialite';
import { LastSignIn } from '@/server/support/LastSignIn';
import { UserFactory } from '@tests/factories';
import { assertAuthenticated, config, get, pestTest, post, route, withCookie, type TestResponse } from '@tests/harness';
import { socialiteReturns } from '@tests/Support/Socialite';

beforeEach(() => {
    config({ 'serveros.coming_soon': false });
    for (const provider of ['google', 'github']) {
        config({ [`services.${provider}.client_id`]: 'id', [`services.${provider}.client_secret`]: 'secret' });
    }
});

/** The last_sign_in cookie the response sets, decrypted like `decrypt($value, false)` (prefix included). */
function lastSignInCookie(response: TestResponse): string | null {
    const cookie = response.baseResponse.cookies.find((c) => c.name === LastSignIn.COOKIE);
    return cookie === undefined ? null : decryptString(cookie.value);
}

function signsInWith(provider: string): void {
    socialiteReturns(provider, new ProviderUser().setRaw({ email_verified: true }).map({ id: '123', name: 'Ada', nickname: 'ada', email: 'ada@example.com', avatar: null }));
}

test('a password sign-in is remembered, and stays after signing out', async () => {
    const user = await UserFactory.new().create();

    const response = await post(route('login.store'), { email: user.email, password: 'password' });
    expect(lastSignInCookie(response)).toContain('password');

    cookieJar().flushQueuedCookies();
    expect(lastSignInCookie(await post(route('logout')))).toBeNull();
});

test('a wrong password leaves nothing', async () => {
    const user = await UserFactory.new().create();

    const response = await post(route('login.store'), { email: user.email, password: 'wrong' });

    expect(lastSignInCookie(response)).toBeNull();
});

pestTest('Google and GitHub sign-ins are remembered by name', [['google'], ['github']], async (provider: string) => {
    signsInWith(provider);

    const response = await get(`/auth/${provider}/callback`);

    await assertAuthenticated();
    expect(lastSignInCookie(response)).toContain(provider);
});

test('through the code prompt, Google still counts as Google and a recovery code as the password', async () => {
    const codes: TwoFactorAuthenticationProviderContract = {
        verify: (_secret, code) => code === '123456',
        generateSecretKey: () => 'secret',
        qrCodeUrl: () => 'otpauth://totp/test',
    };
    app.instance(TWO_FACTOR_PROVIDER, codes);
    const user = await UserFactory.new().withTwoFactor().create({ email: 'ada@example.com' });
    signsInWith('google');

    (await get('/auth/google/callback')).assertRedirect(route('two-factor.login'));
    expect(lastSignInCookie(await post(route('two-factor.login.store'), { code: '123456' }))).toContain('google');

    await post(route('logout'));
    await post(route('login.store'), { email: user.email, password: 'password' });
    expect(lastSignInCookie(await post(route('two-factor.login.store'), { recovery_code: 'recovery-code-1' }))).toContain('password');
});

test('signing in outside the sign-in routes, as View as does, leaves it alone', async () => {
    const user = await UserFactory.new().create();

    const response = await get(route('login'));
    await Auth.login(user);

    expect(lastSignInCookie(response)).toBeNull();
    expect(Cookie.getQueuedCookies()).toEqual([]);
});

pestTest('the sign-in page marks the remembered method', [['password'], ['passkey'], ['google'], ['github']], async (method: string) => {
    (await withCookie(LastSignIn.COOKIE, method).get(route('login'))).assertInertia((page) => page.where('lastUsed', method));
});

test('the sign-in page ignores a method it no longer offers, or one it never knew', async () => {
    config({ 'services.github.client_id': null });

    (await withCookie(LastSignIn.COOKIE, 'github').get(route('login'))).assertInertia((page) => page.where('lastUsed', null));
    (await withCookie(LastSignIn.COOKIE, 'carrier-pigeon').get(route('login'))).assertInertia((page) => page.where('lastUsed', null));
    (await get(route('login'))).assertInertia((page) => page.where('lastUsed', null));
});
