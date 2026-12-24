/**
 * tests/Feature/Auth/RegistrationTest.php (a PHPUnit class; setUp skips unless
 * Fortify has registration).
 */
import { expect, test } from 'vitest';
import { User } from '@/server/models/User';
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
    // New accounts start on the new dashboard.
    expect((await User.query().where('email', 'test@example.com').sole()).dashboard_design).toBe('new');
    response.assertRedirect(route('dashboard', {}, false));
});
