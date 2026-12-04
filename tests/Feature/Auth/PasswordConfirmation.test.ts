/** tests/Feature/Auth/PasswordConfirmationTest.php (a PHPUnit class). */
import { test } from 'vitest';
import { UserFactory } from '@tests/factories';
import { actingAs, get, route } from '@tests/harness';

test('Confirm password screen can be rendered', async () => {
    const user = await UserFactory.new().create();

    const response = await actingAs(user).get(route('password.confirm'));

    response.assertOk();

    response.assertInertia((page) => page.component('auth/ConfirmPassword'));
});

test('Password confirmation requires authentication', async () => {
    const response = await get(route('password.confirm'));

    response.assertRedirect(route('login'));
});
