/**
 * tests/Feature/WorkspaceRegistrationTest.php
 */
import { expect, test } from 'vitest';
import { CreateNewUser } from '@/server/actions/Fortify/CreateNewUser';
import { Auth } from '@/server/auth';
import { Http } from '@/server/httpClient';
import { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Turnstile } from '@/server/support/Auth/Turnstile';
import { WorkspaceSlugs, workspaceSlugs } from '@/server/support/WorkspaceSlugs';
import { UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, assertGuest, config, get, getJson, mailExchangers, pestTest, post, route } from '@tests/harness';

function registrationData(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
        name: 'Alex Rivera',
        email: 'alex@northwind.dev',
        password: 'password',
        password_confirmation: 'password',
        ...overrides,
    };
}

async function userByEmail(email: string): Promise<User> {
    return (await User.query().where('email', email).first()) as User;
}

test('users can pick their workspace name when registering', async () => {
    (await post(route('register.store'), registrationData({ workspace: 'Northwind' }))).assertRedirect(route('dashboard', {}, false));

    const user = await userByEmail('alex@northwind.dev');
    const workspace = (await user.defaultWorkspace()) as Workspace;

    expect(workspace.slug).toBe('northwind');
    expect(workspace.name).toBe('Northwind');
    expect((await workspace.related<User>('owner'))!.is(user)).toBe(true);
    const member = (await workspace.members().first()) as User;
    expect((member.getRelation('pivot') as { getAttribute(key: string): unknown }).getAttribute('role')).toBe('owner');
});

test('a workspace is generated from the name when none is picked', async () => {
    (await post(route('register.store'), registrationData())).assertSessionHasNoErrors();

    expect(((await (await userByEmail('alex@northwind.dev')).defaultWorkspace()) as Workspace).slug).toBe('alex-rivera');
});

test('a generated workspace avoids names that are taken', async () => {
    await WorkspaceFactory.new().create({ slug: 'alex-rivera' });

    (await post(route('register.store'), registrationData())).assertSessionHasNoErrors();

    const slug = ((await (await userByEmail('alex@northwind.dev')).defaultWorkspace()) as Workspace).slug;

    expect(slug).not.toBe('alex-rivera');
    expect(slug.startsWith('alex-rivera-')).toBe(true);
});

test('taken workspace names are rejected with suggestions', async () => {
    await WorkspaceFactory.new().create({ slug: 'northwind' });

    (await post(route('register.store'), registrationData({ workspace: 'northwind' }))).assertSessionHasErrors({
        workspace: 'That workspace name is taken. Try northwind-hq or northwind-team.',
    });

    await assertGuest();
    expect(await User.query().where('email', 'alex@northwind.dev').exists()).toBe(false);
});

pestTest('reserved and malformed workspace names are rejected', [['www'], ['admin'], ['ab'], ['north.wind'], ['north_wind'], ['north wind'], ['a'.repeat(33)]], async (slug: string) => {
    (await post(route('register.store'), registrationData({ workspace: slug }))).assertSessionHasErrors('workspace');
});

test('the availability check reports free names', async () => {
    (await getJson(route('workspaces.availability', { slug: 'Northwind' }))).assertOk().assertExactJson({
        slug: 'northwind',
        available: true,
        message: null,
        suggestions: [],
    });
});

test('the availability check suggests free alternatives for taken names', async () => {
    await WorkspaceFactory.new().create({ slug: 'northwind' });
    await WorkspaceFactory.new().create({ slug: 'northwind-hq' });

    const response = (await getJson(route('workspaces.availability', { slug: 'northwind' })))
        .assertOk()
        .assertJsonPath('available', false)
        .assertJsonPath('message', 'That workspace name is taken.')
        .assertJsonCount(3, 'suggestions');

    const suggestions = response.json('suggestions') as string[];

    expect(suggestions).not.toContain('northwind-hq');
    for (const slug of suggestions) expect(await workspaceSlugs().isAvailable(slug)).toBe(true);
});

test('suggestions stay within the length limit', async () => {
    const long = 'a'.repeat(32);
    await WorkspaceFactory.new().create({ slug: long });

    const suggestions = await workspaceSlugs().suggest(long);

    expect(suggestions).toHaveLength(3);
    for (const slug of suggestions) {
        expect(slug).toMatch(WorkspaceSlugs.PATTERN_REGEX);
        expect(Buffer.byteLength(slug)).toBeLessThanOrEqual(32);
    }
});

test('signing up celebrates the trial once, on the first workspace page', async () => {
    await post(route('register.store'), {
        name: 'Sam',
        email: 'sam@example.com',
        password: 'password',
        password_confirmation: 'password',
    });

    const user = await User.query().where('email', 'sam@example.com').sole();
    await user.markEmailAsVerified();
    actingAs((await user.fresh())!);
    const workspace = await user.workspaces().sole();
    const home = `${workspace.url()}/`;

    (await get(home)).assertRedirect(`${home}welcome`);
    (await get(`${home}welcome`)).assertInertia((page) => page.where('celebrate', false));
    (await post(`${home}welcome/finish`)).assertRedirect(home.replace(/\/+$/, ''));

    (await get(home)).assertInertia((page) => page.where('celebrate', true));
    (await get(home)).assertInertia((page) => page.where('celebrate', false));
});

test('throwaway inboxes can’t sign up, by their domain or by the mail service behind it', async () => {
    (await post(route('register.store'), registrationData({ email: 'rtq7m2x9@maxxspace.com' }))).assertSessionHasErrors({
        email: 'Use an email address you keep. Temporary inboxes can’t be used for a ServerOS account.',
    });
    (await post(route('register.store'), registrationData({ email: 'someone@mail.yopmail.com' }))).assertSessionHasErrors('email');

    mailExchangers().hosts['brand-new-temp.xyz'] = ['in.mail.tm'];
    (await post(route('register.store'), registrationData({ email: 'a@brand-new-temp.xyz' }))).assertSessionHasErrors('email');

    mailExchangers().hosts['acme.dev'] = ['aspmx.l.google.com'];
    (await post(route('register.store'), registrationData({ email: 'sam@acme.dev' }))).assertSessionHasNoErrors();
    expect(await User.query().where('email', 'like', '%maxxspace%').exists()).toBe(false);
});

test('one network can only make a few accounts an hour', async () => {
    for (let i = 1; i <= CreateNewUser.SIGNUPS_PER_HOUR; i++) {
        (await post(route('register.store'), registrationData({ email: `person${i}@acme.dev`, workspace: `team-${i}` }))).assertSessionHasNoErrors();
        await Auth.logout();
    }

    (await post(route('register.store'), registrationData({ email: 'one-more@acme.dev', workspace: 'one-more' }))).assertSessionHasErrors('email');
    expect(await User.query().where('email', 'one-more@acme.dev').exists()).toBe(false);
});

test('an email can’t be changed to a throwaway inbox either', async () => {
    const user = await UserFactory.new().create();

    (await actingAs(user).patch(route('profile.update'), { name: user.name, email: 'x@maxxspace.com' })).assertSessionHasErrors('email');
});

test('with Turnstile set up, signing up needs Cloudflare to say it was a person', async () => {
    config({ 'services.turnstile': { site_key: '0x4AAAAAAAsite', secret_key: '0x4AAAAAAAsecret' } });
    Http.fake({
        [Turnstile.VERIFY_URL]: Http.sequence()
            .push({ success: false, 'error-codes': ['invalid-input-response'] })
            .push({ success: true }),
    });

    (await get(route('register'))).assertInertia((page) => page.where('turnstileSiteKey', '0x4AAAAAAAsite'));

    (await post(route('register.store'), registrationData({ email: 'bot@acme.dev', 'cf-turnstile-response': 'bad' }))).assertSessionHasErrors('turnstile');
    (await post(route('register.store'), registrationData({ email: 'sam@acme.dev', 'cf-turnstile-response': 'good' }))).assertSessionHasNoErrors();

    expect(await User.query().pluck('email')).toEqual(['sam@acme.dev']);
    Http.assertSent((request) => request.url() === Turnstile.VERIFY_URL && request.data().secret === '0x4AAAAAAAsecret' && request.data().response === 'good');
});

test('without Turnstile keys, signing up asks Cloudflare nothing', async () => {
    config({ 'services.turnstile': { site_key: null, secret_key: null } });
    Http.fake();

    (await get(route('register'))).assertInertia((page) => page.where('turnstileSiteKey', null));
    (await post(route('register.store'), registrationData())).assertSessionHasNoErrors();

    Http.assertNotSent((request) => request.url() === Turnstile.VERIFY_URL);
});
