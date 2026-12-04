/**
 * tests/Feature/Auth/AccountSecurityTest.php
 *
 * `app('url')->setRequest(Request::create('https://evil.example/...'))` is a request
 * scope for https://evil.example here: route() builds on the scoped request's root.
 */
import { sql } from 'kysely';
import { expect, test } from 'vitest';
import { Auth } from '@/server/auth';
import { Gate } from '@/server/auth/gate';
import { runScoped } from '@/server/context';
import { db, toDbDateTime } from '@/server/db';
import { STAFF_TWO_FACTOR_MESSAGE } from '@/server/http/middleware/app/AccountGuard';
import { Request } from '@/server/http/Request';
import { config as configValue } from '@/server/laravel/config';
import { now } from '@/server/laravel/clock';
import { decrypt, encrypt } from '@/server/laravel/encrypter';
import { Passkey } from '@/server/models/Passkey';
import { User } from '@/server/models/User';
import { AnonymousNotifiable, Notification } from '@/server/notifications';
import { EmailChanged } from '@/server/notifications/EmailChanged';
import { ResetPassword, VerifyEmail } from '@/server/notifications/auth';
import { GoogleTeamAccess } from '@/server/support/Auth/GoogleTeamAccess';
import { UserFactory, WorkspaceFactory, WorkspaceInvitationFactory } from '@tests/factories';
import { actingAs, assertAuthenticatedAs, config, from, get, post, route, testRoute } from '@tests/harness';

const time = () => Math.floor(now().getTime() / 1000);

/** Like Request::create('https://evil.example/...') set on the URL generator. */
function onEvilHost<T>(path: string, fn: () => T): T {
    return runScoped(fn, { request: new Request(`https://evil.example${path}`) });
}

async function otherSession(user: User, id: string): Promise<void> {
    await db()
        .insertInto('sessions')
        .values({
            id,
            user_id: user.id,
            ip_address: '203.0.113.9',
            user_agent: 'Stolen cookie',
            payload: Buffer.from(JSON.stringify([])).toString('base64'),
            last_activity: time(),
        } as never)
        .execute();
}

async function inviteOnlyInstall(): Promise<void> {
    config({ 'serveros.edition': 'self-hosted', 'serveros.sign_ups': 'closed' });
    await db()
        .updateTable('install_identity')
        .set({ set_up_at: toDbDateTime(now()) } as never)
        .where('id', '=', 1)
        .execute();
}

test('the emailed reset link points at the panel, whatever host the request came in on', async () => {
    Notification.fake();
    const user = await UserFactory.new().create();

    await post('https://evil.example/forgot-password', { email: user.email });

    Notification.assertSentTo(user, ResetPassword, (notification: ResetPassword) =>
        onEvilHost('/forgot-password', () => String(notification.toMail(user).actionUrl).startsWith('https://serveros.test/reset-password/')),
    );
});

test('the emailed verify link points at the panel, whatever host the request came in on', async () => {
    const user = await UserFactory.new().unverified().create();

    const url = onEvilHost('/register', () => String(new VerifyEmail().toMail(user).actionUrl));

    expect(url.startsWith('https://serveros.test/email/verify/')).toBe(true);
});

test('asking for a reset link says the same thing whether or not the email has an account', async () => {
    Notification.fake();
    const user = await UserFactory.new().create();

    const known = await from('/forgot-password').post('/forgot-password', { email: user.email });
    const status = known.session!.get('status');
    const unknown = await from('/forgot-password').post('/forgot-password', { email: 'nobody@example.com' });
    const unknownStatus = unknown.session!.get('status');
    const again = await from('/forgot-password').post('/forgot-password', { email: user.email });

    known.assertSessionHasNoErrors();
    unknown.assertSessionHasNoErrors();
    again.assertSessionHasNoErrors();
    expect(unknownStatus).toBe(status);
    expect(again.session!.get('status')).toBe(status);
});

test('an email can’t be taken twice by changing its case', async () => {
    await UserFactory.new().create({ email: 'Ada@Example.com' });
    const eve = await UserFactory.new().create();

    (await actingAs(eve).patch(route('profile.update'), { name: 'Eve', email: 'ada@EXAMPLE.com', current_password: 'password' })).assertSessionHasErrors('email');
    await Auth.logout();

    (await post(route('register.store'), { name: 'Eve', email: 'ada@example.com', password: 'password', password_confirmation: 'password' })).assertSessionHasErrors('email');

    expect(await User.query().whereRaw(sql`lower(email) = ${'ada@example.com'}`).count()).toBe(1);
});

test('a changed email is kept in lower case, and the same email in another case isn’t a change', async () => {
    const user = await UserFactory.new().create({ email: 'Sam@Example.com' });

    (await actingAs(user).patch(route('profile.update'), { name: 'Sam', email: 'sam@example.com' })).assertSessionHasNoErrors();
    expect((await user.fresh())!.email).toBe('Sam@Example.com');
    expect((await user.fresh())!.email_verified_at).not.toBeNull();

    (await actingAs(user).patch(route('profile.update'), { name: 'Sam', email: ' Sam@New.Example.com ', current_password: 'password' })).assertSessionHasNoErrors();
    expect((await user.fresh())!.email).toBe('sam@new.example.com');
});

test('changing your email needs your password, and the old address hears about it', async () => {
    Notification.fake();
    const user = await UserFactory.new().create({ email: 'sam@example.com' });

    (await actingAs(user).patch(route('profile.update'), { name: 'Sam', email: 'eve@example.com' })).assertSessionHasErrors('current_password');
    (await actingAs(user).patch(route('profile.update'), { name: 'Sam', email: 'eve@example.com', current_password: 'wrong' })).assertSessionHasErrors('current_password');
    expect((await user.fresh())!.email).toBe('sam@example.com');
    Notification.assertNothingSent();

    (await actingAs(user).patch(route('profile.update'), { name: 'Samantha', email: user.email })).assertSessionHasNoErrors();
    expect((await user.fresh())!.name).toBe('Samantha');

    (await actingAs(user).patch(route('profile.update'), { name: 'Sam', email: 'sam@new.example.com', current_password: 'password' })).assertSessionHasNoErrors();
    expect((await user.fresh())!.email).toBe('sam@new.example.com');
    Notification.assertSentOnDemand(EmailChanged, (notification: EmailChanged, _channels: string[], notifiable: AnonymousNotifiable) => {
        return notifiable.routes.mail === 'sam@example.com' && notification.newEmail === 'sam@new.example.com';
    });
});

test('someone who only signs in with Google or GitHub can change their email without a password', async () => {
    Notification.fake();
    const user = await UserFactory.new().withoutPassword().create({ email: 'sam@example.com' });

    (await actingAs(user).patch(route('profile.update'), { name: 'Sam', email: 'sam@new.example.com' })).assertSessionHasNoErrors();

    expect((await user.fresh())!.email).toBe('sam@new.example.com');
    Notification.assertSentOnDemand(EmailChanged);
});

test('changing your password signs out your other devices', async () => {
    const user = await UserFactory.new().create({ remember_token: 'old-token' });
    await otherSession(user, 'a'.repeat(40));
    await otherSession(await UserFactory.new().create(), 'b'.repeat(40));

    (await actingAs(user).put(route('user-password.update'), { current_password: 'password', password: 'new-password', password_confirmation: 'new-password' })).assertSessionHasNoErrors();

    expect((await db().selectFrom('sessions').select('id').execute()).map((r) => r.id)).toEqual(['b'.repeat(40)]);
    expect((await user.fresh())!.remember_token).not.toBe('old-token');
    await assertAuthenticatedAs(user);
});

test('resetting your password signs out every device', async () => {
    Notification.fake();
    const user = await UserFactory.new().create({ remember_token: 'old-token' });
    await otherSession(user, 'a'.repeat(40));

    await post('/forgot-password', { email: user.email });
    const sent = Notification.sent<ResetPassword>(user, ResetPassword);
    expect(sent.length).toBeGreaterThan(0);
    for (const notification of sent) {
        (await post(route('password.update'), { token: notification.token, email: user.email, password: 'new-password', password_confirmation: 'new-password' })).assertSessionHasNoErrors();
    }
    Notification.assertSentTo(user, ResetPassword, () => true);

    expect(Number((await db().selectFrom('sessions').select(sql<number>`count(*)`.as('n')).where('user_id', '=', user.id).executeTakeFirst())?.n)).toBe(0);
    expect((await user.fresh())!.remember_token).not.toBe('old-token');
});

test('a passkey only counts for required two-factor when this session signed in with it', async () => {
    const workspace = await WorkspaceFactory.new().create({ require_two_factor: true });
    const sam = await UserFactory.new().create();
    await workspace.members().attach(sam, { role: 'admin' });
    await Passkey.query().forceCreate({ user_id: sam.id, name: 'Laptop', credential_id: 'abc', credential: [] });
    const machines = workspace.url() + '/machines';

    (await actingAs(sam).withSession({ [GoogleTeamAccess.VIA]: 'password' }).get(machines))
        .assertRedirect('https://' + workspace.host() + '/user/confirm-password')
        .assertSessionHas('url.intended', machines);
    (await actingAs(sam).withSession({ [GoogleTeamAccess.VIA]: 'passkey' }).get(machines)).assertOk();

    expect(await workspace.satisfiesTwoFactor(sam)).toBe(true);
});

test('a self-hosted panel is invite only once it has an owner', async () => {
    await inviteOnlyInstall();
    const workspace = await WorkspaceFactory.new().create();
    const signUp = (email: string) => post(route('register.store'), { name: 'Grace Hopper', email, password: 'password', password_confirmation: 'password' });

    (await signUp('stranger@example.com')).assertSessionHasErrors('email');
    expect(await User.query().where('email', 'stranger@example.com').exists()).toBe(false);
    (await get(route('register'))).assertInertia((page) => page.where('inviteOnly', true));

    await WorkspaceInvitationFactory.new().for(workspace).create({ email: 'grace@example.com', role: 'admin' });
    (await signUp('Grace@Example.com')).assertSessionHasNoErrors();
    expect(await User.query().where('email', 'grace@example.com').exists()).toBe(true);

    await Auth.logout();
    await db()
        .updateTable('workspace_invitations')
        .set({ expires_at: toDbDateTime(now().subDay()) } as never)
        .execute();
    (await signUp('late@example.com')).assertSessionHasErrors('email');

    config({ 'serveros.sign_ups': 'open' });
    (await signUp('open@example.com')).assertSessionHasNoErrors();
    expect(await User.query().where('email', 'open@example.com').exists()).toBe(true);
});

test('serveros.com sign-ups stay open whatever the setting says', async () => {
    config({ 'serveros.sign_ups': 'closed' });
    await WorkspaceFactory.new().create();

    (await post(route('register.store'), { name: 'Ada Lovelace', email: 'ada@example.com', password: 'password', password_confirmation: 'password' })).assertSessionHasNoErrors();

    expect(await User.query().where('email', 'ada@example.com').exists()).toBe(true);
});

test('new two-factor secrets are 160 bits', async () => {
    const user = await UserFactory.new().create();

    (await actingAs(user).withSession({ 'auth.password_confirmed_at': time() }).post(route('two-factor.enable'))).assertSessionHasNoErrors();

    expect(String(decrypt((await user.fresh())!.two_factor_secret)).length).toBe(32);
});

test('staff need two-factor on for the admin pages and Pulse, and are told how to get it', async () => {
    testRoute('get', 'admin/test-page', () => 'Admin', { middleware: ['web', 'auth', 'verified', 'App\\Http\\Middleware\\StaffTwoFactor', 'can:viewAdmin'] });
    const admin = await UserFactory.new().admin().create();
    await admin.forceFill({ two_factor_secret: null, two_factor_recovery_codes: null, two_factor_confirmed_at: null }).save();

    expect(await Gate.forUser(admin).allows('viewAdmin')).toBe(false);
    expect(await Gate.forUser(admin).allows('viewPulse')).toBe(false);
    expect(configValue<string[]>('pulse.middleware')).toContain('App\\Http\\Middleware\\StaffTwoFactor');

    (await actingAs(admin).get('/admin/test-page')).assertRedirect(route('security.edit')).assertSessionHas('inertia.flash_data.toast.message', STAFF_TWO_FACTOR_MESSAGE);
    (await actingAs(admin).getJson('/admin/test-page')).assertForbidden().assertJson({ message: STAFF_TWO_FACTOR_MESSAGE });
    (await actingAs(admin).get('/settings/profile')).assertInertia((page) => page.where('staff.admin', true));

    await admin.forceFill({ two_factor_secret: encrypt('secret'), two_factor_confirmed_at: now() }).save();

    expect(await Gate.forUser((await admin.fresh())!).allows('viewAdmin')).toBe(true);
    (await actingAs((await admin.fresh())!).get('/admin/test-page')).assertOk();
});

test('an older account that shares its email with another apart from case can still save its name', async () => {
    const older = await UserFactory.new().create({ email: 'Sam@Example.com' });
    await UserFactory.new().create({ email: 'sam@example.com' });

    (await actingAs(older).patch(route('profile.update'), { name: 'Samantha', email: 'Sam@Example.com' })).assertSessionHasNoErrors();

    expect((await older.fresh())!.name).toBe('Samantha');
    expect((await older.fresh())!.email).toBe('Sam@Example.com');
});

