/** tests/Feature/GoogleTeamAccessTest.php */
import { beforeEach, expect, test } from 'vitest';
import { artisan } from '@/server/console/kernel';
import { Plan } from '@/server/enums/Plan';
import { TWO_FACTOR_PROVIDER, type TwoFactorAuthenticationProviderContract } from '@/server/fortify/TwoFactorAuthenticationProvider';
import { app } from '@/server/laravel/container';
import { now } from '@/server/laravel/clock';
import { Activity } from '@/server/models/Activity';
import { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { WorkspaceEmailDomain } from '@/server/models/WorkspaceEmailDomain';
import { WorkspaceJoinRequest } from '@/server/models/WorkspaceJoinRequest';
import { Notification } from '@/server/notifications/NotificationManager';
import { WorkspaceJoinRequested } from '@/server/notifications/WorkspaceJoinRequested';
import { User as ProviderUser } from '@/server/socialite';
import { GoogleTeamAccess } from '@/server/support/Auth/GoogleTeamAccess';
import { UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, assertAuthenticatedAs, assertGuest, config, get, pestTest, post, route, testSession, txtRecords, withSession } from '@tests/harness';
import { logout, socialiteDriver, socialiteReturns } from '@tests/Support/Socialite';

beforeEach(() => {
    config({ 'serveros.coming_soon': false });
    for (const provider of ['google', 'github']) {
        config({ [`services.${provider}.client_id`]: 'id', [`services.${provider}.client_secret`]: 'secret' });
    }
});

function gtaHost(workspace: Workspace, path: string): string {
    return workspace.url() + path;
}

function googleAccount(email: string, hd: string | null, verified = true, id = 'g-1'): ProviderUser {
    const raw: Record<string, unknown> = { email_verified: verified };
    if (hd !== null) raw.hd = hd;
    return new ProviderUser().setRaw(raw).map({ id, name: 'Ada Lovelace', nickname: 'ada', email, avatar: null });
}

function googleReturns(user: ProviderUser): void {
    socialiteReturns('google', user);
}

const txtFake = txtRecords;

async function ownerOf(workspace: Workspace): Promise<User> {
    return (await workspace.related<User>('owner'))!;
}

async function verifiedDomainFor(plan: Plan = Plan.Pro, join = 'auto', domain = 'acme.com', attributes: Record<string, unknown> = {}): Promise<Workspace> {
    const workspace = await WorkspaceFactory.new().onPlan(plan).create();
    await workspace.forceFill({ domain_join: join, ...attributes }).save();
    await (await workspace.emailDomains().create({ domain })).forceFill({ verified_at: now() }).save();

    return workspace;
}

const session = (key: string) => testSession().get(key, null);

test('a domain is added, then verified by its TXT record', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();

    (await actingAs(await ownerOf(workspace)).post(gtaHost(workspace, '/settings/email-domains'), { domain: ' https://Acme.COM/ ' })).assertSessionHasNoErrors();

    const domain = await WorkspaceEmailDomain.query().sole();
    expect(domain.domain).toBe('acme.com');
    expect(domain.isVerified()).toBe(false);
    expect(domain.recordName()).toBe('_serveros-verify.acme.com');
    expect(domain.recordValue().startsWith('serveros-domain-verification=')).toBe(true);

    await actingAs(await ownerOf(workspace)).post(gtaHost(workspace, `/settings/email-domains/${domain.id}/check`));
    expect((await domain.fresh())!.isVerified()).toBe(false);
    expect((await domain.fresh())!.checked_at).not.toBeNull();

    txtFake().records['_serveros-verify.acme.com'] = ['v=spf1 -all', domain.recordValue()];
    await actingAs(await ownerOf(workspace)).post(gtaHost(workspace, `/settings/email-domains/${domain.id}/check`));

    expect((await domain.fresh())!.isVerified()).toBe(true);
    const actions = await Activity.query().where('workspace_id', workspace.id).pluck('action');
    expect(actions).toContain('email_domain.add');
    expect(actions).toContain('email_domain.verified');
});

test('the record works on the domain itself too', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Business).create();
    const domain = await workspace.emailDomains().create({ domain: 'acme.com' });
    txtFake().records['acme.com'] = ['"' + domain.recordValue() + '"'];

    await actingAs(await ownerOf(workspace)).post(gtaHost(workspace, `/settings/email-domains/${domain.id}/check`));

    expect((await domain.fresh())!.isVerified()).toBe(true);
});

pestTest('public mail domains and ours are refused', [['gmail.com'], ['Outlook.com'], ['yahoo.com'], ['icloud.com'], ['proton.me'], ['serveros.test'], ['acme.serveros.test'], ['not a domain']], async (input: string) => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();

    (await actingAs(await ownerOf(workspace)).post(gtaHost(workspace, '/settings/email-domains'), { domain: input })).assertSessionHasErrors('domain');

    expect(await WorkspaceEmailDomain.query().count()).toBe(0);
});

test('a domain verified by another workspace cannot be verified again', async () => {
    const other = await verifiedDomainFor();
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();

    (await actingAs(await ownerOf(workspace)).post(gtaHost(workspace, '/settings/email-domains'), { domain: 'acme.com' })).assertSessionHasErrors('domain');

    const mine = await workspace.emailDomains().create({ domain: 'acme.com' });
    txtFake().records['_serveros-verify.acme.com'] = [mine.recordValue()];
    await actingAs(await ownerOf(workspace)).post(gtaHost(workspace, `/settings/email-domains/${mine.id}/check`));

    expect((await mine.fresh())!.isVerified()).toBe(false);
    expect((await other.emailDomains().sole()).isVerified()).toBe(true);
});

test('verified domains need a plan, and settings rights', async () => {
    config({ 'serveros.hard_paywall': false });
    const essential = await WorkspaceFactory.new().trialExpired().create();
    (await actingAs(await ownerOf(essential)).post(gtaHost(essential, '/settings/email-domains'), { domain: 'acme.com' })).assertSessionHasErrors('domain');

    const pro = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const member = await UserFactory.new().create();
    await pro.members().attach(member.id, { role: 'member' });
    (await actingAs(member).post(gtaHost(pro, '/settings/email-domains'), { domain: 'acme.com' })).assertForbidden();

    expect(await WorkspaceEmailDomain.query().count()).toBe(0);
});

test('the daily check unverifies a domain whose record is gone, but not on a DNS hiccup', async () => {
    const workspace = await verifiedDomainFor();
    const domain = await workspace.emailDomains().sole();
    const kept = await (await verifiedDomainFor(undefined, undefined, 'globex.com')).emailDomains().sole();
    txtFake().records['_serveros-verify.globex.com'] = [kept.recordValue()];
    const flaky = await (await verifiedDomainFor(undefined, undefined, 'initech.com')).emailDomains().sole();
    txtFake().failing = ['_serveros-verify.initech.com', 'initech.com'];

    await artisan('email-domains:recheck').assertSuccessful();

    expect((await domain.fresh())!.isVerified()).toBe(false);
    expect((await kept.fresh())!.isVerified()).toBe(true);
    expect((await flaky.fresh())!.isVerified()).toBe(true);
    expect(await Activity.query().where('workspace_id', workspace.id).where('action', 'email_domain.unverified').exists()).toBe(true);
});

test('a Google account on a verified domain joins with the chosen role and lands there', async () => {
    const workspace = await verifiedDomainFor(undefined, undefined, undefined, { domain_join_role: 'viewer' });
    googleReturns(googleAccount('ada@acme.com', 'acme.com'));

    const response = await get('/auth/google/callback');

    const user = await User.query().where('email', 'ada@acme.com').sole();
    response.assertRedirect(workspace.url());
    expect(await workspace.roleOf(user)).toBe('viewer');
    expect(session(GoogleTeamAccess.VIA)).toBe('google');
    expect(session(GoogleTeamAccess.HD)).toBe('acme.com');

    const entry = await Activity.query().where('workspace_id', workspace.id).where('action', 'member.join').sole();
    expect(entry.user_id).toBe(user.id);
    expect(entry.meta).toMatchObject({ via: 'google_domain', domain: 'acme.com', role: 'Viewer' });
});

test('somewhere they were going already wins', async () => {
    const workspace = await verifiedDomainFor();
    googleReturns(googleAccount('ada@acme.com', 'acme.com'));

    (await withSession({ 'url.intended': 'https://serveros.test/settings/profile' }).get('/auth/google/callback')).assertRedirect('https://serveros.test/settings/profile');

    expect(await workspace.members().where('email', 'ada@acme.com').exists()).toBe(true);
});

pestTest(
    'nobody joins without a matching, verified Google Workspace domain',
    {
        'hd for another domain': [() => googleAccount('ada@acme.com', 'other.com'), null],
        'a personal account on the domain, no hd': [() => googleAccount('ada@acme.com', null), null],
        'hd without the email matching': [() => googleAccount('ada@gmail.com', 'acme.com'), null],
        'a domain nobody verified': [() => googleAccount('ada@globex.com', 'globex.com'), 'globex.com'],
    } as Record<string, [() => ProviderUser, string | null]>,
    async (makeAccount: () => ProviderUser, hd: string | null) => {
        const account = makeAccount();
        await verifiedDomainFor();
        const unverified = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
        await unverified.forceFill({ domain_join: 'auto' }).save();
        await unverified.emailDomains().create({ domain: 'globex.com' });
        await UserFactory.new().create({ email: account.getEmail() });
        googleReturns(account);

        await get('/auth/google/callback');

        const user = await User.query().where('email', account.getEmail()).sole();
        expect(await user.workspaces().count()).toBe(0);
        expect(await WorkspaceJoinRequest.query().count()).toBe(0);
        expect(session(GoogleTeamAccess.HD)).toBe(hd);
    },
);

test('an unverified Google email never gets as far as joining', async () => {
    const workspace = await verifiedDomainFor();
    googleReturns(googleAccount('ada@acme.com', 'acme.com', false));

    (await get('/auth/google/callback')).assertSessionHas('oauth_error');

    await assertGuest();
    expect(await workspace.members().count()).toBe(1);
});

test('joining as a custom role sits it on top of Viewer, on Scale', async () => {
    const workspace = await verifiedDomainFor(Plan.Business);
    const role = await workspace.customRoles().create({ name: 'Ops', permissions: ['manage-machines'] });

    (await actingAs(await ownerOf(workspace)).put(gtaHost(workspace, '/settings/domain-join'), { mode: 'auto', role: `custom:${role.id}` })).assertSessionHasNoErrors();
    await logout();

    googleReturns(googleAccount('ada@acme.com', 'acme.com'));
    await get('/auth/google/callback');

    const user = await User.query().where('email', 'ada@acme.com').sole();
    expect(await workspace.roleOf(user)).toBe('viewer');
    expect((await workspace.customRoleOf(user))?.is(role) ?? null).toBe(true);
});

test('the join role needs a plan, and is one of this workspace’s roles', async () => {
    config({ 'serveros.hard_paywall': false });
    const lapsed = await WorkspaceFactory.new().trialExpired().create();
    (await actingAs(await ownerOf(lapsed)).put(gtaHost(lapsed, '/settings/domain-join'), { mode: 'auto', role: 'admin' })).assertSessionHasErrors('mode');

    const pro = await WorkspaceFactory.new().onPlan(Plan.Essential).create();
    (await actingAs(await ownerOf(pro)).put(gtaHost(pro, '/settings/domain-join'), { mode: 'auto', role: 'custom:999' })).assertSessionHasErrors('role');
    (await actingAs(await ownerOf(pro)).put(gtaHost(pro, '/settings/domain-join'), { mode: 'auto', role: 'owner' })).assertSessionHasErrors('role');
    (await actingAs(await ownerOf(pro)).put(gtaHost(pro, '/settings/domain-join'), { mode: 'request', role: 'member' })).assertSessionHasNoErrors();

    expect((await pro.fresh())!.domain_join).toBe('request');
    expect(await Activity.query().where('workspace_id', pro.id).where('action', 'sign_in.domain_join').exists()).toBe(true);
});

test('a workspace with no plan stops letting people in by domain', async () => {
    const workspace = await verifiedDomainFor();
    await workspace.forceFill({ plan: null, trial_ends_at: now().subDay() }).save();
    googleReturns(googleAccount('ada@acme.com', 'acme.com'));

    await get('/auth/google/callback');

    expect(await workspace.members().count()).toBe(1);
});

test('asking to join: admins hear about it and decide', async () => {
    Notification.fake();
    const workspace = await verifiedDomainFor(undefined, 'request');
    const admin = await UserFactory.new().create();
    await workspace.members().attach(admin.id, { role: 'admin' });
    googleReturns(googleAccount('ada@acme.com', 'acme.com'));

    (await get('/auth/google/callback')).assertRedirect('https://serveros.test/join-requests');

    const ada = await User.query().where('email', 'ada@acme.com').sole();
    const request = await WorkspaceJoinRequest.query().sole();
    expect(await workspace.hasMember(ada)).toBe(false);
    expect(request.state).toBe('pending');
    expect(request.domain).toBe('acme.com');
    Notification.assertSentTo([await ownerOf(workspace), admin], WorkspaceJoinRequested);

    (await get('https://serveros.test/join-requests')).assertInertia((page) => page.component('auth/JoinRequested').where('workspaces', [workspace.name]));

    await logout();
    await get('/auth/google/callback');
    expect(await WorkspaceJoinRequest.query().count()).toBe(1);

    (await actingAs(admin).get(gtaHost(workspace, '/settings/members'))).assertInertia((page) => page.has('joinRequests', 1).where('joinRequests.0.email', 'ada@acme.com'));

    (await actingAs(admin).post(gtaHost(workspace, `/settings/join-requests/${request.id}/approve`), { role: 'member' })).assertSessionHasNoErrors();

    expect(await workspace.roleOf(ada)).toBe('member');
    expect((await request.fresh())!.state).toBe('approved');
    expect((await request.fresh())!.decided_by).toBe(admin.id);
    expect((await Activity.query().where('workspace_id', workspace.id).where('action', 'member.request_approve').first())?.meta).toMatchObject({
        via: 'google_domain_request',
        role: 'Member',
    });
});

test('a request turned down stays down; members cannot decide', async () => {
    const workspace = await verifiedDomainFor(undefined, 'request');
    const member = await UserFactory.new().create();
    await workspace.members().attach(member.id, { role: 'member' });
    googleReturns(googleAccount('ada@acme.com', 'acme.com'));
    await get('/auth/google/callback');
    await logout();
    const request = await WorkspaceJoinRequest.query().sole();

    (await actingAs(member).post(gtaHost(workspace, `/settings/join-requests/${request.id}/approve`), { role: 'member' })).assertForbidden();

    (await actingAs(await ownerOf(workspace)).post(gtaHost(workspace, `/settings/join-requests/${request.id}/deny`))).assertSessionHasNoErrors();
    expect((await request.fresh())!.state).toBe('denied');
    expect(await Activity.query().where('workspace_id', workspace.id).where('action', 'member.request_deny').exists()).toBe(true);

    await logout();
    await get('/auth/google/callback');
    expect(await WorkspaceJoinRequest.query().scope('pending').count()).toBe(0);
    expect(await workspace.members().where('email', 'ada@acme.com').exists()).toBe(false);
});

test('someone removed does not come straight back through the domain', async () => {
    const workspace = await verifiedDomainFor();
    googleReturns(googleAccount('ada@acme.com', 'acme.com'));
    await get('/auth/google/callback');
    const ada = await User.query().where('email', 'ada@acme.com').sole();
    expect(await workspace.hasMember(ada)).toBe(true);
    await logout();

    await actingAs(await ownerOf(workspace)).delete(gtaHost(workspace, `/settings/members/${ada.id}`));
    await logout();

    await get('/auth/google/callback');
    expect(await workspace.hasMember(ada)).toBe(false);
});

test('through the code prompt, the person still joins once the code is right', async () => {
    const codes = {
        verify: (_secret: string, code: string) => code === '123456',
    } as unknown as TwoFactorAuthenticationProviderContract;
    app.instance(TWO_FACTOR_PROVIDER, codes);

    const workspace = await verifiedDomainFor();
    const ada = await UserFactory.new().withTwoFactor().create({ email: 'ada@acme.com' });
    googleReturns(googleAccount('ada@acme.com', 'acme.com'));

    (await get('/auth/google/callback')).assertRedirect(route('two-factor.login'));
    expect(await workspace.hasMember(ada)).toBe(false);

    await post(route('two-factor.login.store'), { code: '000000' });
    expect(await workspace.hasMember(ada)).toBe(false);

    (await post(route('two-factor.login.store'), { code: '123456' })).assertRedirect(workspace.url());

    expect(await workspace.hasMember(ada)).toBe(true);
    expect(session(GoogleTeamAccess.VIA)).toBe('google');
    expect(session(GoogleTeamAccess.HD)).toBe('acme.com');
});

test('a password sign-in after a Google try at the code prompt carries no domain', async () => {
    const workspace = await verifiedDomainFor();
    const ada = await UserFactory.new().withTwoFactor().create({ email: 'ada@acme.com' });
    googleReturns(googleAccount('ada@acme.com', 'acme.com'));
    await get('/auth/google/callback');

    await ada.forceFill({ two_factor_secret: null, two_factor_confirmed_at: null }).save();
    await post(route('login.store'), { email: 'ada@acme.com', password: 'password' });

    await assertAuthenticatedAs(ada);
    expect(session(GoogleTeamAccess.VIA)).toBe('password');
    expect(session(GoogleTeamAccess.HD)).toBeNull();
    expect(await workspace.hasMember(ada)).toBe(false);
});

test('when Google is required, a password session is sent through Google', async () => {
    const workspace = await verifiedDomainFor(undefined, 'off', undefined, { require_google_sign_in: true });
    const sam = await UserFactory.new().create({ email: 'sam@acme.com' });
    await workspace.members().attach(sam.id, { role: 'admin' });

    (await actingAs(sam)
        .withSession({ [GoogleTeamAccess.VIA]: 'password' })
        .get(gtaHost(workspace, '/settings/members'))).assertInertia((page) =>
        page.component('auth/GoogleSignInRequired').where('workspace', workspace.name).where('domains', ['acme.com']),
    );

    (await actingAs(sam)
        .withSession({ [GoogleTeamAccess.VIA]: 'google', [GoogleTeamAccess.HD]: 'gmail.com' })
        .getJson(gtaHost(workspace, '/settings/members')))
        .assertForbidden()
        .assertJson({ code: 'google_sign_in_required' });

    (await actingAs(sam)
        .withSession({ [GoogleTeamAccess.VIA]: 'google', [GoogleTeamAccess.HD]: 'acme.com' })
        .get(gtaHost(workspace, '/settings/members'))).assertInertia((page) => page.component('workspace/settings/Members'));
});

test('the owner always gets in, however they signed in', async () => {
    const workspace = await verifiedDomainFor(undefined, 'off', undefined, { require_google_sign_in: true });

    (await actingAs(await ownerOf(workspace))
        .withSession({ [GoogleTeamAccess.VIA]: 'password', 'auth.password_confirmed_at': Math.floor(Date.now() / 1000) })
        .get(gtaHost(workspace, '/settings/security')))
        .assertOk()
        .assertInertia((page) => page.component('workspace/settings/Security').where('googleSignIn.requireGoogle', true));

    (await actingAs(await ownerOf(workspace)).put(gtaHost(workspace, '/settings/require-google'), { require: false })).assertSessionHasNoErrors();
    expect((await workspace.fresh())!.require_google_sign_in).toBe(false);
});

test('turning it on needs a verified domain, and a way in for whoever does it', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const sam = await UserFactory.new().create();
    await workspace.members().attach(sam.id, { role: 'admin' });
    const domain = await workspace.emailDomains().create({ domain: 'acme.com' });

    (await actingAs(await ownerOf(workspace)).put(gtaHost(workspace, '/settings/require-google'), { require: true })).assertSessionHasErrors('require');

    await domain.forceFill({ verified_at: now() }).save();

    (await actingAs(sam)
        .withSession({ [GoogleTeamAccess.VIA]: 'password' })
        .put(gtaHost(workspace, '/settings/require-google'), { require: true })).assertSessionHasErrors('require');

    (await actingAs(sam)
        .withSession({ [GoogleTeamAccess.VIA]: 'google', [GoogleTeamAccess.HD]: 'acme.com' })
        .put(gtaHost(workspace, '/settings/require-google'), { require: true })).assertSessionHasNoErrors();

    expect((await workspace.fresh())!.require_google_sign_in).toBe(true);
    expect(await Activity.query().where('workspace_id', workspace.id).where('action', 'sign_in.require_google_on').exists()).toBe(true);

    (await actingAs(await ownerOf(workspace)).delete(gtaHost(workspace, `/settings/email-domains/${domain.id}`))).assertSessionHasErrors('domain');
});

test('turning it on needs a plan', async () => {
    config({ 'serveros.hard_paywall': false });
    const workspace = await verifiedDomainFor(undefined, 'off');
    await workspace.forceFill({ plan: null, trial_ends_at: now().subDay() }).save();

    (await actingAs(await ownerOf(workspace)).put(gtaHost(workspace, '/settings/require-google'), { require: true })).assertSessionHasErrors('require');
});

test('sign in with Google from the page: signed out, then back to the workspace', async () => {
    const workspace = await verifiedDomainFor(undefined, 'off', undefined, { require_google_sign_in: true });
    const sam = await UserFactory.new().create({ email: 'sam@acme.com' });
    await workspace.members().attach(sam.id, { role: 'member' });

    (await actingAs(sam).post(gtaHost(workspace, '/sign-in/google'))).assertRedirect('https://serveros.test/auth/google/redirect');

    await assertGuest();
    expect(session('url.intended')).toBe(workspace.url());

    await sam.socialAccounts().create({ provider: 'google', provider_id: 'g-1', email: 'sam@acme.com' });
    googleReturns(googleAccount('sam@acme.com', 'acme.com'));
    (await get('/auth/google/callback')).assertRedirect(workspace.url());

    (await get(gtaHost(workspace, '/settings/members'))).assertInertia((page) => page.component('workspace/settings/Members'));
});

test('a GitHub sign-in clears the Google domain', async () => {
    await verifiedDomainFor();
    const ada = await UserFactory.new().create({ email: 'ada@acme.com' });
    await ada.socialAccounts().create({ provider: 'github', provider_id: '42', email: 'ada@acme.com' });

    socialiteDriver('github', { user: () => googleAccount('ada@acme.com', 'acme.com', true, '42') });

    await withSession({ [GoogleTeamAccess.HD]: 'acme.com' }).get('/auth/github/callback');

    await assertAuthenticatedAs(ada);
    expect(session(GoogleTeamAccess.VIA)).toBe('github');
    expect(session(GoogleTeamAccess.HD)).toBeNull();
    expect(await ada.workspaces().count()).toBe(0);
});
