/**
 * tests/Feature/Settings/SecurityTest.php (a PHPUnit class: junit names
 * `test_security_page_is_displayed` "Security page is displayed").
 */
import { expect, test } from 'vitest';
import { Features } from '@/server/fortify/Fortify';
import { Hash } from '@/server/laravel/hash';
import { UserFactory } from '@tests/factories';
import { actingAs, config, fortifyLacks, route, type AssertableInertia } from '@tests/harness';

const time = () => Math.floor(Date.now() / 1000);

test.skipIf(fortifyLacks(Features.twoFactorAuthentication()))('Security page is displayed', async () => {
    // Features::twoFactorAuthentication([...]) / Features::passkeys([...]) write fortify-options.<feature>.
    config({
        'fortify-options.two-factor-authentication': { confirm: true, confirmPassword: true },
        'fortify-options.passkeys': { confirmPassword: true },
    });

    const user = await UserFactory.new().create();

    (await actingAs(user).withSession({ 'auth.password_confirmed_at': time() }).get(route('security.edit'))).assertInertia((page: AssertableInertia) =>
        page.component('settings/Security').where('canManagePasskeys', true).where('passkeys', []).where('canManageTwoFactor', true).where('twoFactorEnabled', false),
    );
});

test.skipIf(fortifyLacks(Features.twoFactorAuthentication()))('Security page requires password confirmation when enabled', async () => {
    const user = await UserFactory.new().create();

    config({ 'fortify-options.two-factor-authentication': { confirm: true, confirmPassword: true } });

    const response = await actingAs(user).get(route('security.edit'));

    response.assertRedirect(route('password.confirm'));
});

test.skipIf(fortifyLacks(Features.twoFactorAuthentication()))('Security page renders without two factor when feature is disabled', async () => {
    config({ 'fortify.features': [] });

    const user = await UserFactory.new().create();

    (await actingAs(user).withSession({ 'auth.password_confirmed_at': time() }).get(route('security.edit')))
        .assertOk()
        .assertInertia((page: AssertableInertia) =>
            page
                .component('settings/Security')
                .where('canManagePasskeys', false)
                .where('passkeys', [])
                .where('canManageTwoFactor', false)
                .missing('twoFactorEnabled')
                .missing('requiresConfirmation'),
        );
});

test('Password can be updated', async () => {
    const user = await UserFactory.new().create();

    const response = await actingAs(user).from(route('security.edit')).put(route('user-password.update'), {
        current_password: 'password',
        password: 'new-password',
        password_confirmation: 'new-password',
    });

    response.assertSessionHasNoErrors().assertRedirect(route('security.edit'));

    expect(await Hash.check('new-password', (await user.refresh()).password)).toBe(true);
});

test('Correct password must be provided to update password', async () => {
    const user = await UserFactory.new().create();

    const response = await actingAs(user).from(route('security.edit')).put(route('user-password.update'), {
        current_password: 'wrong-password',
        password: 'new-password',
        password_confirmation: 'new-password',
    });

    response.assertSessionHasErrors('current_password').assertRedirect(route('security.edit'));
});
