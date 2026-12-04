/**
 * tests/Feature/Auth/VerificationNotificationTest.php (a PHPUnit class; setUp skips
 * unless Fortify has email-verification).
 */
import { test } from 'vitest';
import { Notification } from '@/server/notifications';
import { VerifyEmail } from '@/server/notifications/auth';
import { UserFactory } from '@tests/factories';
import { actingAs, fortifyLacks, route } from '@tests/harness';

const skip = fortifyLacks('email-verification');

test.skipIf(skip)('Sends verification notification', async () => {
    Notification.fake();

    const user = await UserFactory.new().unverified().create();

    (await actingAs(user).post(route('verification.send'))).assertRedirect(route('home'));

    Notification.assertSentTo(user, VerifyEmail);
});

test.skipIf(skip)('Does not send verification notification if email is verified', async () => {
    Notification.fake();

    const user = await UserFactory.new().create();

    (await actingAs(user).post(route('verification.send'))).assertRedirect(route('dashboard', {}, false));

    Notification.assertNothingSent();
});
