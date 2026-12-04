/**
 * tests/Feature/Settings/ProfileUpdateTest.php (a PHPUnit class: junit names
 * `test_profile_page_is_displayed` "Profile page is displayed").
 */
import { expect, test } from 'vitest';
import { UserFactory } from '@tests/factories';
import { actingAs, assertGuest, route } from '@tests/harness';

test('Profile page is displayed', async () => {
    const user = await UserFactory.new().create();

    const response = await actingAs(user).get(route('profile.edit'));

    response.assertOk();
});

test('Profile information can be updated', async () => {
    const user = await UserFactory.new().create();

    const response = await actingAs(user).patch(route('profile.update'), {
        name: 'Test User',
        email: 'test@example.com',
        current_password: 'password',
    });

    response.assertSessionHasNoErrors().assertRedirect(route('profile.edit'));

    await user.refresh();

    expect(user.name).toBe('Test User');
    expect(user.email).toBe('test@example.com');
    expect(user.email_verified_at).toBeNull();
});

test('Email verification status is unchanged when the email address is unchanged', async () => {
    const user = await UserFactory.new().create();

    const response = await actingAs(user).patch(route('profile.update'), {
        name: 'Test User',
        email: user.email,
    });

    response.assertSessionHasNoErrors().assertRedirect(route('profile.edit'));

    expect((await user.refresh()).email_verified_at).not.toBeNull();
});

test('User can delete their account', async () => {
    const user = await UserFactory.new().create();

    const response = await actingAs(user).delete(route('profile.destroy'), {
        password: 'password',
    });

    response.assertSessionHasNoErrors();

    await assertGuest();
    expect(await user.fresh()).toBeNull();
});

test('Correct password must be provided to delete account', async () => {
    const user = await UserFactory.new().create();

    const response = await actingAs(user).from(route('profile.edit')).delete(route('profile.destroy'), {
        password: 'wrong-password',
    });

    response.assertSessionHasErrors('password').assertRedirect(route('profile.edit'));

    expect(await user.fresh()).not.toBeNull();
});
