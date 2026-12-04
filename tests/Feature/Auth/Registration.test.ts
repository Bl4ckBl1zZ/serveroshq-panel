/**
 * tests/Feature/Auth/RegistrationTest.php (a PHPUnit class; setUp skips unless
 * Fortify has registration).
 */
import { test } from 'vitest';
import { assertAuthenticated, fortifyLacks, get, post, route } from '@tests/harness';

const skip = fortifyLacks('registration');

test.skipIf(skip)('Registration screen can be rendered', async () => {
    const response = await get(route('register'));

    response.assertOk();
});

test.skipIf(skip)('New users can register', async () => {
    const response = await post(route('register.store'), {
        name: 'Test User',
        email: 'test@example.com',
        password: 'password',
        password_confirmation: 'password',
    });

    await assertAuthenticated();
    response.assertRedirect(route('dashboard', {}, false));
});
