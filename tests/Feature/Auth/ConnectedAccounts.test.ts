/**
 * tests/Feature/Auth/ConnectedAccountsTest.php
 */
import { beforeEach, expect, test } from 'vitest';
import { redirect } from '@/server/http/redirect';
import { User as ProviderUser } from '@/server/socialite';
import { UserFactory } from '@tests/factories';
import { actingAs, config, route } from '@tests/harness';
import { socialiteDriver } from '@tests/Support/Socialite';

beforeEach(() => {
    config({ 'serveros.coming_soon': false });
    for (const provider of ['google', 'github']) {
        config({ [`services.${provider}.client_id`]: 'id', [`services.${provider}.client_secret`]: 'secret' });
    }
});

function connectingAs(provider: string, id: string, email: string): void {
    const account = new ProviderUser().setRaw({ email_verified: true }).map({ id, name: 'Ada', email });
    socialiteDriver(provider, { user: () => account, redirect: () => redirect('https://accounts.example.test/auth') });
}

test('a Google sign-up can set a password without a current one, then needs it', async () => {
    const user = await UserFactory.new().withoutPassword().create();

    (await actingAs(user).get(route('security.edit'))).assertOk().assertInertia((page) => page.where('hasPassword', false));

    (
        await actingAs(user).put(route('user-password.update'), {
            password: 'a-brand-new-Passw0rd!',
            password_confirmation: 'a-brand-new-Passw0rd!',
        })
    ).assertSessionHasNoErrors();
    expect((await user.refresh()).password_set_at).not.toBeNull();

    (
        await actingAs(user).put(route('user-password.update'), {
            password: 'another-Passw0rd!x',
            password_confirmation: 'another-Passw0rd!x',
        })
    ).assertSessionHasErrors('current_password');
});

test('someone with a password still confirms it before Security', async () => {
    (await actingAs(await UserFactory.new().create()).get(route('security.edit'))).assertRedirect(route('password.confirm'));
});

test('connecting GitHub from Settings links it, and Google can then be disconnected', async () => {
    const user = await UserFactory.new().withoutPassword().create();
    await user.socialAccounts().create({ provider: 'google', provider_id: 'g-1', email: user.email });

    (await actingAs(user).get(route('security.edit'))).assertInertia((page) =>
        page.where('connectedAccounts.0.provider', 'google').where('connectedAccounts.0.canDisconnect', false),
    );
    await actingAs(user).delete(route('social.disconnect', 'google'));
    expect(await user.socialAccounts().count()).toBe(1);

    connectingAs('github', 'gh-9', 'ada@users.github.test');
    (await actingAs(user).from(route('security.edit')).get(route('social.connect', 'github'))).assertRedirect('https://accounts.example.test/auth');
    (await actingAs(user).get('/auth/github/callback')).assertRedirect(route('security.edit'));
    expect(await user.socialAccounts().where('provider', 'github').value('provider_id')).toBe('gh-9');

    (await actingAs(user).delete(route('social.disconnect', 'google'))).assertRedirect();
    expect(await user.socialAccounts().pluck('provider')).toEqual(['github']);
});

test('an account already linked to someone else is not taken over', async () => {
    const other = await UserFactory.new().create();
    await other.socialAccounts().create({ provider: 'github', provider_id: 'gh-9', email: 'x@example.com' });
    const user = await UserFactory.new().create();

    connectingAs('github', 'gh-9', 'x@example.com');
    await actingAs(user)
        .withSession({ 'auth.password_confirmed_at': Math.floor(Date.now() / 1000) })
        .get(route('social.connect', 'github'));
    (await actingAs(user).get('/auth/github/callback')).assertRedirect(route('security.edit'));

    expect(await user.socialAccounts().count()).toBe(0);
    expect(await other.socialAccounts().count()).toBe(1);
});

test('a signed-in visit to the callback without connecting just goes to the dashboard', async () => {
    (await actingAs(await UserFactory.new().create()).get('/auth/google/callback')).assertRedirect();
});
