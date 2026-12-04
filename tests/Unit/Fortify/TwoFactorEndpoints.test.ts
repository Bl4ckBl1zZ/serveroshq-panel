/**
 * Fortify's two-factor endpoints (vendor/laravel/fortify/src/Http/Controllers), the
 * shapes the Vue/React security page reads. Not a Pest port: Fortify's own behaviour.
 */
import { expect, test } from 'vitest';
import { Auth } from '@/server/auth';
import { config } from '@/server/laravel/config';
import { Google2FA } from '@/server/fortify/TwoFactorAuthenticationProvider';
import { decrypt, encrypt } from '@/server/laravel/encrypter';
import { UserFactory } from '@tests/factories';
import { actingAs, assertAuthenticatedAs, assertGuest, post, postJson, route, withSession } from '@tests/harness';

const confirmed = () => ({ 'auth.password_confirmed_at': Math.floor(Date.now() / 1000) });
const SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

test('enabling makes a 32 character secret and eight recovery codes, and the JSON answer is ""', async () => {
    const user = await UserFactory.new().create();

    const response = await actingAs(user).withSession(confirmed()).postJson(route('two-factor.enable'));
    response.assertOk();
    expect(response.getContent()).toBe('""');

    const fresh = (await user.fresh())!;
    expect(String(decrypt(fresh.two_factor_secret))).toMatch(/^[A-Z2-7]{32}$/);
    expect(fresh.recoveryCodes()).toHaveLength(8);
    expect(fresh.two_factor_confirmed_at).toBeNull();
});

test('a browser enable goes back with the Fortify status', async () => {
    const user = await UserFactory.new().create();

    (await actingAs(user).withSession(confirmed()).from(route('security.edit')).post(route('two-factor.enable')))
        .assertRedirect(route('security.edit'))
        .assertSessionHas('status', 'two-factor-authentication-enabled');
});

test('the QR code, secret key and recovery codes', async () => {
    const user = await UserFactory.new().create();
    (await actingAs(user).withSession(confirmed()).getJson(route('two-factor.qr-code'))).assertOk().assertExactJson([]);
    (await actingAs(user).withSession(confirmed()).getJson(route('two-factor.secret-key'))).assertNotFound();
    (await actingAs(user).withSession(confirmed()).getJson(route('two-factor.recovery-codes'))).assertExactJson([]);

    await user.forceFill({ two_factor_secret: encrypt(SECRET), two_factor_recovery_codes: encrypt(JSON.stringify(['a-b', 'c-d'])) }).save();

    const qr = await actingAs(user).withSession(confirmed()).getJson(route('two-factor.qr-code'));
    qr.assertOk().assertJsonPath('url', `otpauth://totp/${encodeURIComponent(String(config('app.name')))}:${encodeURIComponent(user.email)}?secret=${SECRET}&issuer=${encodeURIComponent(String(config('app.name')))}&algorithm=SHA1&digits=6&period=30`);
    expect(String(qr.json('svg'))).toMatch(/^<svg [^>]*width="192" height="192"/);

    (await actingAs(user).withSession(confirmed()).getJson(route('two-factor.secret-key'))).assertExactJson({ secretKey: SECRET });
    (await actingAs(user).withSession(confirmed()).getJson(route('two-factor.recovery-codes'))).assertExactJson(['a-b', 'c-d']);

    (await actingAs(user).withSession(confirmed()).postJson(route('two-factor.regenerate-recovery-codes'))).assertOk();
    expect((await user.fresh())!.recoveryCodes()).toHaveLength(8);
});

test('a wrong code on confirm goes to the confirmTwoFactorAuthentication bag', async () => {
    const user = await UserFactory.new().create({ two_factor_secret: encrypt(SECRET) });

    (await actingAs(user).withSession(confirmed()).post(route('two-factor.confirm'), { code: '' })).assertSessionHasErrorsIn('confirmTwoFactorAuthentication', 'code');
    expect((await user.fresh())!.two_factor_confirmed_at).toBeNull();
});

test('the challenge: a wrong code goes back with an error, a right one signs in and remembers', async () => {
    const user = await UserFactory.new().withTwoFactor().create({ two_factor_secret: encrypt(SECRET) });

    (await post(route('login.store'), { email: user.email, password: 'password', remember: 'on' })).assertRedirect(route('two-factor.login'));

    (await post(route('two-factor.login.store'), { recovery_code: 'nope' })).assertRedirect(route('two-factor.login')).assertSessionHasErrors({ recovery_code: 'The provided two factor recovery code was invalid.' });
    (await post(route('two-factor.login.store'), { code: '0' })).assertRedirect(route('two-factor.login')).assertSessionHasErrors('code');
    await assertGuest();

    const response = await post(route('two-factor.login.store'), { code: new Google2FA().getCurrentOtp(SECRET) });
    response.assertSessionMissing('login.id');
    await assertAuthenticatedAs(user);
    response.assertCookie(Auth.guard().getRecallerName());
});

test('the challenge without a pending sign-in fails like Fortify', async () => {
    (await withSession({}).postJson(route('two-factor.login.store'), { code: '123456' })).assertUnprocessable().assertJsonValidationErrors('code');
});

// port/oracle/probes/TwoFactorProbeTest.php -> out/two-factor.json: these routes run plain
// RequirePassword in PHP (not RequirePasswordIfSet), and the `two-factor` limiter allows five.
test('a passwordless account still confirms before enabling, as in PHP', async () => {
    const social = await UserFactory.new().withoutPassword().create();

    (await actingAs(social).postJson(route('two-factor.enable'))).assertStatus(423).assertExactJson({ message: 'Password confirmation required.' });
    (await actingAs(social).post(route('two-factor.enable'))).assertRedirect(route('password.confirm'));
});

test('the challenge allows five wrong codes a minute', async () => {
    const user = await UserFactory.new().withTwoFactor().create({ two_factor_secret: encrypt('JBSWY3DPEHPK3PXP') });
    await post(route('login.store'), { email: user.email, password: 'password' });

    const statuses: number[] = [];
    for (let i = 1; i <= 6; i++) statuses.push((await postJson(route('two-factor.login.store'), { code: `x${i}` })).status);
    expect(statuses).toEqual([422, 422, 422, 422, 422, 429]);
});
