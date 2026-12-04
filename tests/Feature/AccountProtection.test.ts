/**
 * tests/Feature/AccountProtectionTest.php. The Mockery provider becomes a plain
 * object in the container under Fortify's contract name.
 */
import { beforeEach, expect, test } from 'vitest';
import { rawDb } from '@/server/orm/db';
import { config as configValue } from '@/server/laravel/config';
import { encrypt } from '@/server/laravel/encrypter';
import { app } from '@/server/laravel/container';
import { TWO_FACTOR_PROVIDER, type TwoFactorAuthenticationProviderContract } from '@/server/fortify/TwoFactorAuthenticationProvider';
import { User } from '@/server/models/User';
import { UserFactory } from '@tests/factories';
import { actingAs, post, route } from '@tests/harness';

const time = () => Math.floor(Date.now() / 1000);

beforeEach(() => {
    const provider: TwoFactorAuthenticationProviderContract = {
        verify: (_secret, code) => code === '123456',
        generateSecretKey: () => 'secret',
        qrCodeUrl: () => 'otpauth://totp/test',
    };
    app.instance(TWO_FACTOR_PROVIDER, provider);
});

const sessionsTable = () => String(configValue('session.table', 'sessions') ?? 'sessions');

async function signedInElsewhere(user: User, id = 'phone'): Promise<void> {
    await rawDb()
        .insertInto(sessionsTable())
        .values({ id, user_id: user.id, ip_address: '203.0.113.9', user_agent: 'Phone', payload: Buffer.from('a:0:{}').toString('base64'), last_activity: time() })
        .execute();
}

async function sessionExists(id: string): Promise<boolean> {
    return (await rawDb().selectFrom('sessions').select('id').where('id', '=', id).executeTakeFirst()) !== undefined;
}

test('turning two-factor on signs you out everywhere else, as changing the password does', async () => {
    const user = await UserFactory.new().create();
    await signedInElsewhere(user);
    const remembered = user.remember_token;
    const confirmed = { 'auth.password_confirmed_at': time() };

    (await actingAs(user).withSession(confirmed).post(route('two-factor.enable'))).assertSessionHasNoErrors();
    expect(await sessionExists('phone')).toBe(true);

    (await actingAs(user).withSession(confirmed).post(route('two-factor.confirm'), { code: '123456' })).assertSessionHasNoErrors();

    expect((await user.fresh())!.two_factor_confirmed_at).not.toBeNull();
    expect(await sessionExists('phone')).toBe(false);
    expect((await user.fresh())!.remember_token).not.toBe(remembered);
    (await actingAs(user).get(route('security.edit'))).assertOk();
});

test('turning two-factor off needs a current code from the app or a recovery code, not just the password', async () => {
    const user = await UserFactory.new().withTwoFactor().create();
    const confirmed = { 'auth.password_confirmed_at': time() };

    (await actingAs(user).withSession(confirmed).delete(route('two-factor.disable'))).assertSessionHasErrors('code');
    (await actingAs(user).withSession(confirmed).delete(route('two-factor.disable'), { code: '000000' })).assertSessionHasErrors('code');
    (await actingAs(user).withSession(confirmed).delete(route('two-factor.disable'), { code: 'recovery-code-2' })).assertSessionHasErrors('code');
    expect((await user.fresh())!.two_factor_confirmed_at).not.toBeNull();

    (await actingAs(user).withSession(confirmed).delete(route('two-factor.disable'), { code: '123 456' })).assertSessionHasNoErrors();
    expect((await user.fresh())!.two_factor_secret).toBeNull();
    expect((await user.fresh())!.two_factor_confirmed_at).toBeNull();

    const other = await UserFactory.new().withTwoFactor().create();
    (await actingAs(other).withSession(confirmed).delete(route('two-factor.disable'), { code: 'recovery-code-1' })).assertSessionHasNoErrors();
    expect((await other.fresh())!.two_factor_confirmed_at).toBeNull();
});

test('an account that signs in with Google or GitHub still needs a code to turn two-factor off', async () => {
    const user = await UserFactory.new().withoutPassword().withTwoFactor().create();
    const confirmed = { 'auth.password_confirmed_at': time() };

    (await actingAs(user).withSession(confirmed).delete(route('two-factor.disable'))).assertSessionHasErrors('code');
    expect((await user.fresh())!.two_factor_confirmed_at).not.toBeNull();

    (await actingAs(user).withSession(confirmed).delete(route('two-factor.disable'), { code: '123456' })).assertSessionHasNoErrors();
    expect((await user.fresh())!.two_factor_confirmed_at).toBeNull();
});

test('guessing codes to turn two-factor off stops after a few tries', async () => {
    const user = await UserFactory.new().withTwoFactor().create();
    const confirmed = { 'auth.password_confirmed_at': time() };

    for (let attempt = 1; attempt <= 5; attempt++) {
        await actingAs(user).withSession(confirmed).delete(route('two-factor.disable'), { code: String(attempt).padStart(6, '0') });
    }
    (await actingAs(user).withSession(confirmed).delete(route('two-factor.disable'), { code: '123456' })).assertSessionHasErrors('code');

    expect((await user.fresh())!.two_factor_confirmed_at).not.toBeNull();
});

test('a two-factor setup that was never confirmed is cleared without a code', async () => {
    const user = await UserFactory.new().create({ two_factor_secret: encrypt('secret'), two_factor_recovery_codes: encrypt(JSON.stringify(['recovery-code-1'])) });

    (await actingAs(user).withSession({ 'auth.password_confirmed_at': time() }).delete(route('two-factor.disable'))).assertSessionHasNoErrors();

    expect((await user.fresh())!.two_factor_secret).toBeNull();
});

test('a name can’t carry a web address into the emails sent for you', async () => {
    (await post(route('register.store'), { name: 'Claim it at prize.example', email: 'alex@northwind.dev', password: 'password', password_confirmation: 'password' })).assertSessionHasErrors('name');
    expect(await User.query().where('email', 'alex@northwind.dev').exists()).toBe(false);

    const user = await UserFactory.new().create();
    for (const name of ['Visit example.com', 'https://evil.test', 'www.evil', 'sam@evil.test']) {
        (await actingAs(user).patch(route('profile.update'), { name, email: user.email })).assertSessionHasErrors('name');
    }

    for (const name of ['Dr. Ada O’Neil-Lovelace', 'José Núñez', 'Mr. J. Smith']) {
        (await actingAs(user).patch(route('profile.update'), { name, email: user.email })).assertSessionHasNoErrors();
        expect((await user.fresh())!.name).toBe(name);
    }
});

test('a new password is at most 128 characters', async () => {
    const user = await UserFactory.new().create();
    const long = 'Aa1!'.repeat(33);

    (await actingAs(user).put(route('user-password.update'), { current_password: 'password', password: long, password_confirmation: long })).assertSessionHasErrors('password');
    (await actingAs(user).put(route('user-password.update'), { current_password: 'password', password: long.slice(0, 128), password_confirmation: long.slice(0, 128) })).assertSessionHasNoErrors();
});
