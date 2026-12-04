/** tests/Feature/SelfHostedEditionTest.php */
import fs from 'node:fs';
import path from 'node:path';
import { expect, test, vi } from 'vitest';
import { CreateNewUser } from '@/server/actions/Fortify/CreateNewUser';
import { CreateWorkspace, createWorkspace } from '@/server/actions/Workspaces/CreateWorkspace';
import { Auth } from '@/server/auth';
import { db } from '@/server/db';
import { Cache } from '@/server/laravel/cache';
import { now } from '@/server/laravel/clock';
import { app } from '@/server/laravel/container';
import { config as readConfig } from '@/server/laravel/config';
import type { TrialCards } from '@/server/models/seams';
import { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { WorkspaceDomain } from '@/server/models/WorkspaceDomain';
import { Edition } from '@/server/support/Edition';
import { entitlements } from '@/server/support/Entitlements/Entitlements';
import { SelfHostedEntitlements } from '@/server/support/Entitlements/SelfHostedEntitlements';
import { Extensions, extensions, setExtensions } from '@/server/support/Extensions/Extensions';
import { UpgradeLink } from '@/server/support/Extensions/UpgradeLink';
import { SetupGuide } from '@/server/support/SetupGuide';
import { UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, call, get, post, route, config as setConfig, testClient } from '@tests/harness';

async function selfHostedInstall(): Promise<void> {
    setConfig({ 'serveros.edition': 'self-hosted' });
    app.forgetInstance('entitlements');
    app.instance('entitlements', new SelfHostedEntitlements());
    await db().updateTable('install_identity').set({ set_up_at: now() } as never).where('id', '=', 1).execute();
}

function selfHostedUrl(workspace: Workspace, p = ''): string {
    return workspace.url() + '/' + p;
}

const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;
const signUp = { name: 'Ada Lovelace', email: 'ada@example.com', password: 'password', password_confirmation: 'password' };

test('serveros.com is not self-hosted unless the edition says so', async () => {
    expect(Edition.selfHosted()).toBe(false);
    expect(entitlements()).not.toBeInstanceOf(SelfHostedEntitlements);

    await selfHostedInstall();

    expect(Edition.selfHosted()).toBe(true);
});

test('a self-hosted install opens on creating its first account, then on signing in, then on the dashboard', async () => {
    await selfHostedInstall();

    (await get('/')).assertRedirect(route('register'));

    const user = await UserFactory.new().create();
    (await get('/')).assertRedirect(route('login'));
    (await actingAs(user).get('/')).assertRedirect(route('dashboard'));
});

test('signing up on serveros.com starts the trial and asks for the email to be checked', async () => {
    (await post(route('register.store'), signUp)).assertRedirect(route('dashboard', {}, false));

    const user = await User.query().where('email', 'ada@example.com').firstOrFail();
    const workspace = await user.ownedWorkspaces().firstOrFail();

    expect(user.hasVerifiedEmail()).toBe(false);
    expect(user.trial_used_at).not.toBeNull();
    expect(workspace.onTrial()).toBe(true);
    expect(await workspace.billingSummary()).not.toHaveProperty('selfHosted');
});

test('the first account on a self-hosted install is its verified owner, with a workspace that has no trial', async () => {
    await selfHostedInstall();

    (await post(route('register.store'), signUp)).assertRedirect(route('dashboard', {}, false));

    const owner = await User.query().where('email', 'ada@example.com').firstOrFail();
    const workspace = await owner.ownedWorkspaces().firstOrFail();

    expect(owner.hasVerifiedEmail()).toBe(true);
    expect(owner.trial_used_at).toBeNull();
    expect(workspace.trial_ends_at).toBeNull();
    expect(workspace.onboarded_at).toBeNull();
    expect(workspace.isActive()).toBe(true);
    expect(await workspace.billingSummary()).toMatchObject({ plan: null, onTrial: false, selfHosted: true });

    await Auth.logout();
    setConfig({ 'serveros.sign_ups': 'open' });
    await post(route('register.store'), { ...signUp, name: 'Grace Hopper', email: 'grace@example.com' });
    expect((await User.query().where('email', 'grace@example.com').firstOrFail()).hasVerifiedEmail()).toBe(false);
});

test('the sign-up page offers no trial on a self-hosted install', async () => {
    (await get(route('register'))).assertInertia((page) => page.component('auth/Register').missing('selfHosted'));

    await selfHostedInstall();

    (await get(route('register'))).assertInertia((page) => page.component('auth/Register').where('selfHosted', true));
});

test('only the first workspace someone owns on a self-hosted install starts with the welcome flow', async () => {
    await selfHostedInstall();
    const user = await UserFactory.new().create();

    const first = await createWorkspace().create(user, null, 'First');
    const second = await createWorkspace().create((await user.fresh())!, null, 'Second');

    expect(first.onboarded_at).toBeNull();
    expect(second.onboarded_at).not.toBeNull();
    expect(second.trial_ends_at).toBeNull();
    expect(CreateWorkspace.getsTrial((await user.fresh())!)).toBe(false);
});

test('the welcome flow has no plan step on a self-hosted install', async () => {
    const workspace = await WorkspaceFactory.new().welcoming().create();
    const owner = await ownerOf(workspace);

    (await actingAs(owner).get(selfHostedUrl(workspace, 'welcome'))).assertInertia((page) => page.component('welcome/Welcome').where('choosePlan', true));

    await selfHostedInstall();

    (await actingAs(owner).get(selfHostedUrl(workspace, 'welcome'))).assertInertia((page) => page.component('welcome/Welcome').where('choosePlan', false));
    (await actingAs(owner).post(selfHostedUrl(workspace, 'welcome/plan'), { plan: 'business', interval: 'annual' })).assertNotFound();
    (await actingAs(owner).postJson(selfHostedUrl(workspace, 'welcome/card'), { plan: 'business', interval: 'annual' })).assertNotFound();

    (await actingAs(owner).post(selfHostedUrl(workspace, 'welcome/finish'), { skipped_at: 'connect' })).assertRedirect(selfHostedUrl(workspace).replace(/\/+$/, ''));
    expect((await workspace.fresh())!.onboarded_at).not.toBeNull();
});

function cardAlwaysNeeded(): void {
    const cards: TrialCards = {
        assign: () => {},
        needsCard: () => true,
        awaitingFirstCharge: () => false,
        trialDays: () => 7,
        verifyPath: () => null,
    };
    app.instance('trialCards', cards);
}

test('skipping the welcome flow on a fresh self-hosted install opens the dashboard for good, whatever a card check says', async () => {
    await selfHostedInstall();
    cardAlwaysNeeded();
    testClient().withoutVite();

    (await post(route('register.store'), signUp)).assertRedirect(route('dashboard', {}, false));
    const owner = await User.query().where('email', 'ada@example.com').firstOrFail();
    const workspace = await owner.ownedWorkspaces().sole();

    (await actingAs(owner).get(selfHostedUrl(workspace))).assertRedirect(selfHostedUrl(workspace, 'welcome'));
    (await actingAs(owner).get(selfHostedUrl(workspace, 'welcome'))).assertInertia((page) => page.component('welcome/Welcome').where('cardRequired', false));

    (await actingAs(owner).post(selfHostedUrl(workspace, 'welcome/finish'), { skipped_at: 'about' })).assertRedirect(selfHostedUrl(workspace).replace(/\/+$/, ''));

    const fresh = (await workspace.fresh())!;
    expect(fresh.onboarded_at).not.toBeNull();
    expect((fresh.welcome as Record<string, unknown>).skipped_at).toBe('about');
    (await actingAs(owner).get(selfHostedUrl(workspace))).assertInertia((page) => page.component('workspace/Home'));
    (await actingAs(owner).get(selfHostedUrl(workspace, 'welcome'))).assertRedirect(selfHostedUrl(workspace).replace(/\/+$/, ''));
});

test('on serveros.com a trial that needs a card still can’t skip the welcome flow', async () => {
    cardAlwaysNeeded();
    const workspace = await WorkspaceFactory.new().welcoming().create();

    (await actingAs(await ownerOf(workspace)).post(selfHostedUrl(workspace, 'welcome/finish'), { skipped_at: 'plan' })).assertRedirect(selfHostedUrl(workspace, 'welcome'));

    expect((await workspace.fresh())!.onboarded_at).toBeNull();
});

test('the dashboard asks for no plan on a self-hosted install', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    const guideGroups = async () => ((await SetupGuide.for(workspace, owner))?.groups ?? []).map((group) => group.key);
    const pageGroups = async () =>
        ((await actingAs(owner).get(selfHostedUrl(workspace, 'setup'))).inertiaProps('guide') as { groups: { key: string }[] }).groups.map((group) => group.key);

    extensions().setUpgradeLink(null);
    expect(await pageGroups()).not.toContain('plan');
    expect(await guideGroups()).not.toContain('plan');

    extensions().setUpgradeLink(new UpgradeLink('Billing', 'workspace.settings.general'));

    (await actingAs(owner).get(selfHostedUrl(workspace, 'setup'))).assertInertia((page) =>
        page
            .component('workspace/SetupGuide')
            .where('guide.groups', (groups: { key: string }[]) => groups.some((group) => group.key === 'plan'))
            .missing('workspace.billing.selfHosted'),
    );
    expect(await guideGroups()).toContain('plan');

    await selfHostedInstall();

    (await actingAs(owner).get(selfHostedUrl(workspace, 'setup'))).assertInertia((page) =>
        page
            .component('workspace/SetupGuide')
            .where('guide.groups', (groups: { key: string }[]) => !groups.some((group) => group.key === 'plan'))
            .where('workspace.billing.selfHosted', true),
    );
    expect(await guideGroups()).not.toContain('plan');
    expect(await guideGroups()).toContain('connect');
});

test('the panel itself never loads Seline, even in production with a token: only a package can, through a head tag', async () => {
    setConfig({ 'app.env': 'production' });
    setConfig({ 'services.seline.token': 'abc123' });
    setExtensions(new Extensions());

    (await get(route('login'))).assertOk().assertDontSee('seline');
    // resources/views/app.blade.php is the root layout here.
    expect(fs.readFileSync(path.resolve(__dirname, '../../src/app/layout.tsx'), 'utf8')).not.toContain('seline');
});

test('on serveros.com any subdomain may get a certificate, as before', async () => {
    const ask = async (domain: string) => (await call('GET', '/api/internal/tls-check', { domain }, {}, {}, { REMOTE_ADDR: '127.0.0.1' })).status;
    const ours = String(readConfig('app.domain'));

    expect(await ask(ours)).toBe(200);
    expect(await ask(`made-up.${ours}`)).toBe(200);
    expect(await ask(`a.b.${ours}`)).toBe(200);
    expect(await ask('evil.test')).toBe(404);
});

test('a self-hosted install only gets certificates for the names it serves', async () => {
    await selfHostedInstall();
    const ask = async (domain: string, ip = '127.0.0.1') => (await call('GET', '/api/internal/tls-check', { domain }, {}, {}, { REMOTE_ADDR: ip })).status;
    const ours = String(readConfig('app.domain'));
    const workspace = await WorkspaceFactory.new().create({ slug: 'acme' });
    await WorkspaceDomain.query().create({ workspace_id: workspace.id, hostname: 'ops.acme.test', purpose: WorkspaceDomain.DASHBOARD, state: 'active' });
    const other = await WorkspaceFactory.new().create({ slug: 'other' });
    await WorkspaceDomain.query().create({ workspace_id: other.id, hostname: 'old.acme.test', purpose: WorkspaceDomain.DASHBOARD, state: 'failed' });

    expect(await ask(ours)).toBe(200);
    expect(await ask(`acme.${ours}`.toUpperCase())).toBe(200);
    expect(await ask(`docs.${ours}`)).toBe(200);
    expect(await ask(`feedback.${ours}`)).toBe(200);
    expect(await ask('ops.acme.test')).toBe(200);
    expect(await ask('old.acme.test')).toBe(404);
    expect(await ask(`made-up.${ours}`)).toBe(404);
    expect(await ask(`x.acme.${ours}`)).toBe(404);
    expect(await ask(`status.${ours}`)).toBe(404);
    expect(await ask(`www.${ours}`)).toBe(404);
    expect(await ask('evil.test')).toBe(404);
    expect(await ask(`acme.${ours}`, '203.0.113.9')).toBe(404);

    setConfig({ 'serveros.status_page': 'acme' });
    expect(await ask(`status.${ours}`)).toBe(200);
});

test('only one sign-up can be a self-hosted install’s first, verified owner', async () => {
    await selfHostedInstall();

    const block = vi.fn(async (_seconds: number, callback: () => Promise<unknown>) => {
        await UserFactory.new().create({ email: 'first@example.com', email_verified_at: now() });
        return callback();
    });
    const root = Cache.getFacadeRoot();
    const lock = vi.spyOn(root, 'lock').mockReturnValue({ block } as never);

    await post(route('register.store'), { ...signUp, name: 'Someone', email: 'second@example.com' });

    expect(lock).toHaveBeenCalledTimes(1);
    expect(lock).toHaveBeenCalledWith(CreateNewUser.FIRST_OWNER_LOCK, 30);
    expect(block).toHaveBeenCalledTimes(1);
    expect(await User.query().count()).toBe(2);
    expect((await User.query().where('email', 'second@example.com').firstOrFail()).hasVerifiedEmail()).toBe(false);
});

test('the first-owner lock is only taken on a self-hosted install with no accounts yet', async () => {
    const lock = vi.spyOn(Cache.getFacadeRoot(), 'lock');

    await post(route('register.store'), signUp);

    expect(lock).not.toHaveBeenCalled();
    expect((await User.query().where('email', 'ada@example.com').firstOrFail()).hasVerifiedEmail()).toBe(false);
});
