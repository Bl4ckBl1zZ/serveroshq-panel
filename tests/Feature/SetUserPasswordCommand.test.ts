/** tests/Feature/SetUserPasswordCommandTest.php */
import { Readable } from 'node:stream';
import { afterEach, expect, test } from 'vitest';
import { artisan } from '@/server/console/kernel';
import { app } from '@/server/laravel/container';
import { Hash } from '@/server/laravel/hash';
import { Password } from '@/server/laravel/validation';
import { AccountEvent } from '@/server/models/AccountEvent';
import { PasswordInput } from '@/server/support/Console/PasswordInput';
import { UserFactory } from '@tests/factories';
import { assertAuthenticated, assertGuest, post } from '@tests/harness';
import { pestTest } from '@tests/harness/pest';

afterEach(() => {
    Password.resetDefaults();
});

function pipeInNewPassword(password: string): void {
    app.instance(PasswordInput.phpClass, new PasswordInput(Readable.from([Buffer.from(password)])));
}

test('it sets the password of the account, whatever the case of the email', async () => {
    const user = await UserFactory.new().create({ email: 'Sam@Example.com', password: 'the-old-password' });
    pipeInNewPassword('Correct-Horse-9-Battery');

    await artisan('user:password', { email: ' SAM@example.COM ' }).expectsOutputToContain('Sam@Example.com has a new password').assertExitCode(0);

    await user.refresh();
    expect(await Hash.check('Correct-Horse-9-Battery', user.password)).toBe(true);
    expect(await Hash.check('the-old-password', user.password)).toBe(false);
    expect(user.password_set_at).not.toBeNull();
    expect(await AccountEvent.query().where('user_id', user.id).where('event', 'password.command').exists()).toBe(true);
});

test('the new password signs in and the old one doesn’t', async () => {
    await UserFactory.new().create({ email: 'sam@example.com', password: 'the-old-password' });
    pipeInNewPassword('Correct-Horse-9-Battery');
    await artisan('user:password', { email: 'sam@example.com' }).assertExitCode(0);

    await post('/login', { email: 'sam@example.com', password: 'the-old-password' });
    await assertGuest();

    await post('/login', { email: 'sam@example.com', password: 'Correct-Horse-9-Battery' });
    await assertAuthenticated();
});

test('whoever was signed in with the old password is signed out', async () => {
    const user = await UserFactory.new().create({ email: 'sam@example.com' });
    const token = user.remember_token;
    pipeInNewPassword('Correct-Horse-9-Battery');

    await artisan('user:password', { email: 'sam@example.com' }).assertExitCode(0);

    await user.refresh();
    expect(user.sessions_ended_at).not.toBeNull();
    expect(user.remember_token).not.toBe(token);
});

test('two-factor stays as it was', async () => {
    const user = await UserFactory.new().withTwoFactor().create({ email: 'sam@example.com' });
    pipeInNewPassword('Correct-Horse-9-Battery');

    await artisan('user:password', { email: 'sam@example.com' }).assertExitCode(0);

    expect((await user.fresh())!.two_factor_confirmed_at).not.toBeNull();
});

pestTest(
    'a password the panel would refuse exits 2 and the old one stays',
    {
        'nothing piped in': [''],
        'too short': ['Short-1a'],
        'longer than 128': ['Aa1-'.repeat(40)],
    },
    async (password: string) => {
        Password.defaults(() => Password.min(12).mixedCase().numbers().symbols());
        const user = await UserFactory.new().create({ email: 'sam@example.com', password: 'the-old-password' });
        pipeInNewPassword(password);

        await artisan('user:password', { email: 'sam@example.com' }).assertExitCode(2);

        expect(await Hash.check('the-old-password', (await user.fresh())!.password)).toBe(true);
        expect(await AccountEvent.query().where('event', 'password.command').exists()).toBe(false);
    },
);

test('an email with no account exits 1', async () => {
    pipeInNewPassword('Correct-Horse-9-Battery');

    await artisan('user:password', { email: 'nobody@example.com' }).expectsOutput('No account uses nobody@example.com.').assertExitCode(1);
});
