/**
 * tests/Feature/Auth/EmailVerificationTest.php (a PHPUnit class; setUp skips unless
 * Fortify has email-verification).
 */
import { expect, test } from 'vitest';
import { Event, Verified } from '@/server/events';
import { now } from '@/server/laravel/clock';
import { sha1 } from '@/server/laravel/hmac';
import { temporarySignedRoute } from '@/server/laravel/url';
import type { User } from '@/server/models/User';
import { UserFactory } from '@tests/factories';
import { actingAs, fortifyLacks, route } from '@tests/harness';

const skip = fortifyLacks('email-verification');

test.skipIf(skip)('Email verification screen can be rendered', async () => {
    const user = await UserFactory.new().unverified().create();

    const response = await actingAs(user).get(route('verification.notice'));

    response.assertOk();
});

test.skipIf(skip)('Unverified users are redirected to the email verification prompt', async () => {
    const user = await UserFactory.new().unverified().create();

    const response = await actingAs(user).get(route('appearance.edit'));

    response.assertRedirect(route('verification.notice'));
});

test.skipIf(skip)('Email can be verified', async () => {
    const user = await UserFactory.new().unverified().create();

    Event.fake();

    const verificationUrl = temporarySignedRoute('verification.verify', now().addMinutes(60), { id: user.id, hash: sha1(user.email) });

    const response = await actingAs(user).get(verificationUrl);

    Event.assertDispatched(Verified);

    expect(((await user.fresh()) as User).hasVerifiedEmail()).toBe(true);
    response.assertRedirect(route('dashboard', {}, false) + '?verified=1');
});

test.skipIf(skip)('Email is not verified with invalid hash', async () => {
    const user = await UserFactory.new().unverified().create();

    Event.fake();

    const verificationUrl = temporarySignedRoute('verification.verify', now().addMinutes(60), { id: user.id, hash: sha1('wrong-email') });

    await actingAs(user).get(verificationUrl);

    Event.assertNotDispatched(Verified);
    expect(((await user.fresh()) as User).hasVerifiedEmail()).toBe(false);
});

test.skipIf(skip)('Email is not verified with invalid user id', async () => {
    const user = await UserFactory.new().unverified().create();

    Event.fake();

    const verificationUrl = temporarySignedRoute('verification.verify', now().addMinutes(60), { id: 123, hash: sha1(user.email) });

    await actingAs(user).get(verificationUrl);

    Event.assertNotDispatched(Verified);
    expect(((await user.fresh()) as User).hasVerifiedEmail()).toBe(false);
});

test.skipIf(skip)('Verified user is redirected to dashboard from verification prompt', async () => {
    const user = await UserFactory.new().create();

    Event.fake();

    const response = await actingAs(user).get(route('verification.notice'));

    Event.assertNotDispatched(Verified);
    response.assertRedirect(route('dashboard', {}, false));
});

test.skipIf(skip)('Already verified user visiting verification link is redirected without firing event again', async () => {
    const user = await UserFactory.new().create();

    Event.fake();

    const verificationUrl = temporarySignedRoute('verification.verify', now().addMinutes(60), { id: user.id, hash: sha1(user.email) });

    (await actingAs(user).get(verificationUrl)).assertRedirect(route('dashboard', {}, false) + '?verified=1');

    Event.assertNotDispatched(Verified);
    expect(((await user.fresh()) as User).hasVerifiedEmail()).toBe(true);
});
