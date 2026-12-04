/**
 * tests/Feature/Auth/PasswordResetTest.php (a PHPUnit class; setUp skips unless
 * Fortify has reset-passwords).
 *
 * PHP makes its follow-up requests inside the assertSentTo callback; here they run on
 * the sent notification first, then assertSentTo checks it was sent (the fake's
 * callbacks are synchronous).
 */
import { expect, test } from 'vitest';
import { Notification } from '@/server/notifications';
import { ResetPassword } from '@/server/notifications/auth';
import { UserFactory } from '@tests/factories';
import { fortifyLacks, get, post, route } from '@tests/harness';

const skip = fortifyLacks('reset-passwords');

test.skipIf(skip)('Reset password link screen can be rendered', async () => {
    const response = await get(route('password.request'));

    response.assertOk();
});

test.skipIf(skip)('Reset password link can be requested', async () => {
    Notification.fake();

    const user = await UserFactory.new().create();

    await post(route('password.email'), { email: user.email });

    Notification.assertSentTo(user, ResetPassword);
});

test.skipIf(skip)('Reset password screen can be rendered', async () => {
    Notification.fake();

    const user = await UserFactory.new().create();

    await post(route('password.email'), { email: user.email });

    const sent = Notification.sent<ResetPassword>(user, ResetPassword);
    expect(sent.length).toBeGreaterThan(0);
    for (const notification of sent) {
        const response = await get(route('password.reset', { token: notification.token }));

        response.assertOk();
    }

    Notification.assertSentTo(user, ResetPassword, () => true);
});

test.skipIf(skip)('Password can be reset with valid token', async () => {
    Notification.fake();

    const user = await UserFactory.new().create();

    await post(route('password.email'), { email: user.email });

    const sent = Notification.sent<ResetPassword>(user, ResetPassword);
    expect(sent.length).toBeGreaterThan(0);
    for (const notification of sent) {
        const response = await post(route('password.update'), {
            token: notification.token,
            email: user.email,
            password: 'password',
            password_confirmation: 'password',
        });

        response.assertSessionHasNoErrors().assertRedirect(route('login'));
    }

    Notification.assertSentTo(user, ResetPassword, () => true);
});

test.skipIf(skip)('Password cannot be reset with invalid token', async () => {
    const user = await UserFactory.new().create();

    const response = await post(route('password.update'), {
        token: 'invalid-token',
        email: user.email,
        password: 'newpassword123',
        password_confirmation: 'newpassword123',
    });

    response.assertSessionHasErrors('email');
});
