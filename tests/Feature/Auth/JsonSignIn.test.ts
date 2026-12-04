/** tests/Feature/Auth/JsonSignInTest.php */
import { expect, test } from 'vitest';
import type { Request } from '@/server/http/Request';
import { encrypt } from '@/server/laravel/encrypter';
import { User } from '@/server/models/User';
import { extensions, SignInHooks } from '@/server/support/Extensions/Extensions';
import { UserFactory } from '@tests/factories';
import { actingAs, assertAuthenticatedAs, assertGuest, postJson, route, testSession, withSession } from '@tests/harness';

test('a json sign-in says where to go next', async () => {
    const user = await UserFactory.new().create();

    (await postJson(route('login.store'), { email: user.email, password: 'password' })).assertOk().assertExactJson({ two_factor: false, redirect: route('dashboard') });

    await assertAuthenticatedAs(user);
});

test('a json sign-in goes where the person was headed', async () => {
    const user = await UserFactory.new().create();

    (await withSession({ 'url.intended': route('dashboard', { to: '/billing' }) }).postJson(route('login.store'), { email: user.email, password: 'password' }))
        .assertOk()
        .assertJsonPath('redirect', route('dashboard', { to: '/billing' }));

    expect(testSession().has('url.intended')).toBe(false);
});

test('a wrong password still answers with errors, and says nothing about where to go', async () => {
    const user = await UserFactory.new().create();

    (await withSession({ 'url.intended': route('dashboard', { to: '/billing' }) }).postJson(route('login.store'), { email: user.email, password: 'wrong-password' }))
        .assertUnprocessable()
        .assertJsonValidationErrors('email')
        .assertJsonMissingPath('redirect');

    await assertGuest();
    expect(testSession().get('url.intended')).toBe(route('dashboard', { to: '/billing' }));
});

test('a json sign-in with two-factor asks for the code first, then says where to go', async () => {
    const user = await UserFactory.new()
        .withTwoFactor()
        .create({ two_factor_secret: encrypt('JBSWY3DPEHPK3PXP') });

    (await postJson(route('login.store'), { email: user.email, password: 'password' })).assertOk().assertExactJson({ two_factor: true });
    await assertGuest();

    (await postJson(route('two-factor.login.store'), { code: '000000' })).assertUnprocessable();
    await assertGuest();

    (await postJson(route('two-factor.login.store'), { recovery_code: 'recovery-code-1' })).assertOk().assertExactJson({ two_factor: false, redirect: route('dashboard') });
    await assertAuthenticatedAs(user);
});

test('a json sign-up says where to go next, and still gets the trial welcome', async () => {
    (
        await withSession({ 'url.intended': route('dashboard', { to: '/billing?choose=pro' }) }).postJson(route('register.store'), {
            name: 'Alex Rivera',
            email: 'alex@northwind.dev',
            password: 'password',
            password_confirmation: 'password',
        })
    )
        .assertCreated()
        .assertExactJson({ redirect: route('dashboard', { to: '/billing?choose=pro' }) });

    await assertAuthenticatedAs((await User.query().where('email', 'alex@northwind.dev').first())!);
    expect(testSession().get('celebrate_trial')).toBe(true);
});

test('a json sign-out answers with nothing, or with where single sign-on wants the person to go', async () => {
    (await actingAs(await UserFactory.new().create()).postJson(route('logout'))).assertNoContent();
    await assertGuest();

    extensions().addSignInHooks(
        new (class extends SignInHooks {
            override signingOut(_req: Request): string | null {
                return 'https://idp.example/logout';
            }
        })(),
    );

    (await actingAs(await UserFactory.new().create()).postJson(route('logout'))).assertOk().assertExactJson({ redirect: 'https://idp.example/logout' });
    await assertGuest();
});

test("the panel's own sign-in pages still move on with an inertia visit", async () => {
    const user = await UserFactory.new().create();

    (await withSession({ 'url.intended': route('dashboard', { to: '/billing' }) }).post(route('login.store'), { email: user.email, password: 'password' })).assertRedirect(
        route('dashboard', { to: '/billing' }),
    );
});
