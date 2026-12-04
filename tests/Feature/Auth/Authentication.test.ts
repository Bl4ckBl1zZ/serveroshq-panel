/**
 * tests/Feature/Auth/AuthenticationTest.php (a PHPUnit class: junit names its
 * `test_users_can_logout` method "Users can logout").
 */
import crypto from 'node:crypto';
import { test } from 'vitest';
import { config } from '@/server/laravel/config';
import { RateLimiter } from '@/server/laravel/rateLimiter';
import { UserFactory } from '@tests/factories';
import { actingAs, assertAuthenticated, assertGuest, fortifyLacks, get, post, route, travel } from '@tests/harness';

const md5 = (s: string) => crypto.createHash('md5').update(s).digest('hex');

test('Login screen can be rendered', async () => {
    (await get(route('login'))).assertOk();
});

test('Users can authenticate using the login screen', async () => {
    const user = await UserFactory.new().create();

    const response = await post(route('login.store'), { email: user.email, password: 'password' });

    await assertAuthenticated();
    response.assertRedirect(route('dashboard', {}, false));
});

test.skipIf(fortifyLacks('two-factor-authentication'))('Users with two factor enabled are redirected to two factor challenge', async () => {
    const user = await UserFactory.new().withTwoFactor().create();

    const response = await post(route('login'), { email: user.email, password: 'password' });

    response.assertRedirect(route('two-factor.login'));
    response.assertSessionHas('login.id', user.id);
    await assertGuest();
});

test('Users can not authenticate with invalid password', async () => {
    const user = await UserFactory.new().create();

    await post(route('login.store'), { email: user.email, password: 'wrong-password' });

    await assertGuest();
});

test('Users can logout', async () => {
    const user = await UserFactory.new().create();

    const response = await actingAs(user).post(route('logout'));

    response.assertRedirect(route('home'));
    await assertGuest();
});

test('Inertia logout from a workspace subdomain does a full visit to the apex', async () => {
    const user = await UserFactory.new().create();

    const response = await actingAs(user)
        .withHeaders({ 'X-Inertia': 'true' })
        .post(`http://acme.${String(config('app.domain'))}/logout`);

    response.assertStatus(409);
    response.assertHeader('X-Inertia-Location', String(config('app.url')).replace(/\/+$/, ''));
    await assertGuest();
});

test('Users are rate limited', async () => {
    const user = await UserFactory.new().create();

    await RateLimiter.increment(md5('login' + [user.email, '127.0.0.1'].join('|')), 60, 5);

    (await post(route('login.store'), { email: user.email, password: 'wrong-password' })).assertTooManyRequests();
});

test('No more than ten sign in attempts in five minutes', async () => {
    const user = await UserFactory.new().create();
    const attempt = () => post(route('login.store'), { email: user.email, password: 'wrong-password' });

    // Five a minute is allowed, twice over.
    for (let i = 0; i < 5; i++) (await attempt()).assertSessionHasErrors('email');
    (await attempt()).assertTooManyRequests();
    travel(61).seconds();
    for (let i = 0; i < 5; i++) (await attempt()).assertSessionHasErrors('email');

    // The minute passing doesn't help once ten have been tried.
    travel(61).seconds();
    (await attempt()).assertTooManyRequests();

    // Five minutes after the first attempt, it's open again.
    travel(4).minutes();
    (await attempt()).assertSessionHasErrors('email');
});
