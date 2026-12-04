/** tests/Feature/SignInMethodsTest.php */
import { expect, test } from 'vitest';
import { ResetUserPassword } from '@/server/actions/Fortify/ResetUserPassword';
import { now } from '@/server/laravel/clock';
import { encrypt } from '@/server/laravel/encrypter';
import { UserFactory } from '@tests/factories';
import { actingAs } from '@tests/harness';

test('adding a passkey or two-factor needs a confirmed email', async () => {
    const user = await UserFactory.new().unverified().create();
    const confirmed = { 'auth.password_confirmed_at': now().getTimestamp() };

    (await actingAs(user).withSession(confirmed).getJson('/user/passkeys/options')).assertForbidden();
    (await actingAs(user).withSession(confirmed).postJson('/user/passkeys')).assertForbidden();
    (await actingAs(user).withSession(confirmed).postJson('/user/two-factor-authentication')).assertForbidden();

    expect((await user.fresh())!.two_factor_secret).toBeNull();
});

test('a confirmed account can still add a passkey', async () => {
    const user = await UserFactory.new().create();

    (await actingAs(user).withSession({ 'auth.password_confirmed_at': now().getTimestamp() }).getJson('/user/passkeys/options')).assertOk();
});

test('resetting the password of an unconfirmed account drops its passkeys and two-factor', async () => {
    const user = await UserFactory.new()
        .unverified()
        .create({
            two_factor_secret: encrypt('secret'),
            two_factor_recovery_codes: encrypt('[]'),
            two_factor_confirmed_at: now(),
        });
    await user.passkeys().create({ name: 'Key', credential_id: 'cred', credential: { publicKey: 'key' } });

    await new ResetUserPassword().reset((await user.fresh())!, {
        password: 'New-Password-1!',
        password_confirmation: 'New-Password-1!',
    });

    await user.refresh();
    expect(await user.passkeys().count()).toBe(0);
    expect(user.two_factor_secret).toBeNull();
    expect(user.two_factor_confirmed_at).toBeNull();
});

test('resetting the password of a confirmed account keeps its passkeys and two-factor', async () => {
    const user = await UserFactory.new().create({
        two_factor_secret: encrypt('secret'),
        two_factor_confirmed_at: now(),
    });
    await user.passkeys().create({ name: 'Key', credential_id: 'cred', credential: { publicKey: 'key' } });

    await new ResetUserPassword().reset((await user.fresh())!, {
        password: 'New-Password-1!',
        password_confirmation: 'New-Password-1!',
    });

    await user.refresh();
    expect(await user.passkeys().count()).toBe(1);
    expect(user.two_factor_secret).not.toBeNull();
});
