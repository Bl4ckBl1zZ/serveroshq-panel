/**
 * tests/Feature/Auth/TwoFactorChallengeTest.php (a PHPUnit class; junit names its
 * methods "Two factor challenge ..."). setUp skips the class without two-factor.
 */
import { test } from 'vitest';
import { Features } from '@/server/fortify/Fortify';
import { UserFactory } from '@tests/factories';
import { fortifyLacks, get, post, route } from '@tests/harness';

const twoFactorTest = test.skipIf(fortifyLacks('two-factor-authentication'));

twoFactorTest('Two factor challenge redirects to login when not authenticated', async () => {
    const response = await get(route('two-factor.login'));

    response.assertRedirect(route('login'));
});

twoFactorTest('Two factor challenge can be rendered', async () => {
    Features.twoFactorAuthentication({
        confirm: true,
        confirmPassword: true,
    });

    const user = await UserFactory.new().withTwoFactor().create();

    await post(route('login'), {
        email: user.email,
        password: 'password',
    });

    (await get(route('two-factor.login'))).assertOk().assertInertia((page) => page.component('auth/TwoFactorChallenge'));
});
