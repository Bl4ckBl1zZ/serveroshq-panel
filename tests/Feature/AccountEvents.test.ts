/**
 * tests/Feature/AccountEventsTest.php.
 */
import crypto from 'node:crypto';
import { expect, test } from 'vitest';
import { db } from '@/server/db';
import { app } from '@/server/laravel/container';
import { TWO_FACTOR_PROVIDER, type TwoFactorAuthenticationProviderContract } from '@/server/fortify/TwoFactorAuthenticationProvider';
import { artisan } from '@/server/console/kernel';
import { allRoutes } from '@/server/http/router';
import { now } from '@/server/laravel/clock';
import { config as readConfig } from '@/server/laravel/config';
import { encrypt } from '@/server/laravel/encrypter';
import { RecordAccountEvents } from '@/server/listeners/RecordAccountEvents';
import { AccountEvent } from '@/server/models/AccountEvent';
import { AdminAction } from '@/server/models/AdminAction';
import { User } from '@/server/models/User';
import { Password } from '@/server/auth/passwords';
import { User as ProviderUser } from '@/server/socialite';
import { AccountEventLine } from '@/server/support/Audit/AccountEventLine';
import { UserFactory } from '@tests/factories';
import { actingAs, call, config, del, get, post, route, Storage, travel, UploadedFile, viewAsUrl, withHeader } from '@tests/harness';
import { socialiteDriver } from '@tests/Support/Socialite';

async function accountLines(user: User): Promise<string[]> {
    const events = await AccountEvent.query().where('user_id', user.id).orderBy('id').get();
    return events.map((e) => AccountEventLine.text(e));
}

function securityAdmin(): Promise<User> {
    return UserFactory.new().admin().create({ name: 'Boss' });
}

async function storedSession(user: User, id: string, agent: string, data: Record<string, unknown> = {}): Promise<void> {
    await db()
        .insertInto('sessions')
        .values({
            id,
            user_id: user.id,
            ip_address: '203.0.113.9',
            user_agent: agent,
            payload: Buffer.from(JSON.stringify(Array.isArray(data) || Object.keys(data).length ? data : [])).toString('base64'),
            last_activity: now().subMinutes(5).getTimestamp(),
        })
        .execute();
}

function twoFactorProvider(verify: (secret: string, code: string) => boolean): void {
    app.instance(TWO_FACTOR_PROVIDER, { verify, generateSecretKey: () => 'secret', qrCodeUrl: () => 'otpauth://totp/test' } as unknown as TwoFactorAuthenticationProviderContract);
}

const MAC_CHROME = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0 Safari/537.36';

const IPHONE_SAFARI = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

test('signing in, a wrong password and signing out are recorded, with the device', async () => {
    const user = await UserFactory.new().create({ email: 'sam@example.com' });

    await post(route('login.store'), { email: 'sam@example.com', password: 'wrong' });
    await withHeader('User-Agent', MAC_CHROME).post(route('login.store'), { email: 'sam@example.com', password: 'password' });
    await post(route('logout'));

    expect(await accountLines(user)).toEqual(['Sign-in failed: wrong password', 'Signed in with your password', 'Signed out']);
    const signIn = await AccountEvent.query().where('event', 'signin').sole();
    expect(signIn.method).toBe('password');
    expect((await AccountEvent.forPerson(user))[1].device).toBe('Chrome on macOS');
});

test('a wrong password for an address with no account keeps nothing, and its lockout only the IP', async () => {
    for (let attempt = 1; attempt <= 7; attempt++) {
        await post(route('login.store'), { email: 'nobody@example.com', password: `guess${attempt}` });
    }

    const lockout = await AccountEvent.query().sole();
    expect(lockout.event).toBe('signin.locked_out');
    expect(lockout.user_id).toBeNull();
    expect(lockout.email).toBeNull();
    expect(lockout.ip).toBe('127.0.0.1');
});

test('a lockout on a real account is theirs, once a minute', async () => {
    const user = await UserFactory.new().create({ email: 'sam@example.com' });

    for (let attempt = 1; attempt <= 8; attempt++) {
        await post(route('login.store'), { email: 'sam@example.com', password: `guess${attempt}` });
    }

    expect(await AccountEvent.query().where('user_id', user.id).where('event', 'signin.failed').count()).toBe(5);
    expect(await AccountEvent.query().where('user_id', user.id).where('event', 'signin.locked_out').count()).toBe(1);

    travel(61).seconds();
    for (let attempt = 1; attempt <= 6; attempt++) {
        await post(route('login.store'), { email: 'sam@example.com', password: `again${attempt}` });
    }
    expect(await AccountEvent.query().where('user_id', user.id).where('event', 'signin.locked_out').count()).toBe(2);
});

test('two-factor sign-ins say how, and a wrong code is a failed sign-in', async () => {
    twoFactorProvider((_secret, code) => code === '123456');
    const user = await UserFactory.new().withTwoFactor().create({ email: 'sam@example.com' });

    await post(route('login.store'), { email: 'sam@example.com', password: 'password' });
    await post(route('two-factor.login.store'), { code: '000000' });
    await post(route('two-factor.login.store'), { code: '123456' });
    await post(route('logout'));
    await post(route('login.store'), { email: 'sam@example.com', password: 'password' });
    await post(route('two-factor.login.store'), { recovery_code: 'recovery-code-1' });

    expect(await accountLines(user)).toEqual([
        'Sign-in failed: wrong two-factor code',
        'Signed in with your password and a two-factor code',
        'Signed out',
        'Signed in with a recovery code',
    ]);
});

test('Google sign-ins say so, through the code prompt too, and a new account says it was made', async () => {
    config({ 'serveros.coming_soon': false, 'services.google.client_id': 'id', 'services.google.client_secret': 'secret' });
    const google = (email: string, id: string) => new ProviderUser().setRaw({ email_verified: true }).map({ id, name: 'Ada', nickname: 'ada', email, avatar: null });
    let answer: ProviderUser | null = null;
    socialiteDriver('google', { user: () => answer! });
    twoFactorProvider(() => true);

    answer = google('ada@example.com', '1');
    await get('/auth/google/callback');
    const ada = await User.query().where('email', 'ada@example.com').sole();
    await post(route('logout'));
    await get('/auth/google/callback');

    const sam = await UserFactory.new().withTwoFactor().create({ email: 'sam@example.com' });
    await sam.socialAccounts().create({ provider: 'google', provider_id: '2', email: 'sam@example.com' });
    await post(route('logout'));
    answer = google('sam@example.com', '2');
    (await get('/auth/google/callback')).assertRedirect(route('two-factor.login'));
    await post(route('two-factor.login.store'), { code: '123456' });

    expect(await accountLines(ada)).toEqual(['Created your account with Google', 'Signed out', 'Signed in with Google', 'Signed out']);
    expect(await accountLines(sam)).toEqual(['Signed in with Google and a two-factor code']);
});

test('View as signing staff in and back out is not a sign-in, and leaving it is not a sign-out', async () => {
    const sam = await UserFactory.new().create();
    const boss = await securityAdmin();

    await actingAs(boss).post(viewAsUrl(sam), { reason: 'Helping' });
    await post('/admin/return');
    await actingAs(boss).post(viewAsUrl(sam), { reason: 'Again' });
    await post(route('logout'));

    expect(await AccountEvent.query().count()).toBe(0);
});

test('a remembered browser coming back is not a new sign-in', async () => {
    const user = await UserFactory.new().create({ email: 'sam@example.com' });
    await post(route('login.store'), { email: 'sam@example.com', password: 'password', remember: 'on' });

    await get(route('profile.edit'));

    expect(await accountLines(user)).toEqual(['Signed in with your password']);
});

test('password, two-factor and passkey changes are recorded', async () => {
    const user = await UserFactory.new().create();
    const confirmed = { 'auth.password_confirmed_at': Math.floor(Date.now() / 1000) };

    await actingAs(user).put(route('user-password.update'), { current_password: 'password', password: 'new-Password-123', password_confirmation: 'new-Password-123' });
    await actingAs(user).withSession(confirmed).post(route('two-factor.enable'));
    await actingAs(user).withSession(confirmed).delete(route('two-factor.disable'));
    await user.forceFill({ two_factor_secret: encrypt('secret'), two_factor_recovery_codes: encrypt('[]'), two_factor_confirmed_at: now() }).save();
    await actingAs(user).withSession(confirmed).post(route('two-factor.regenerate-recovery-codes'));
    const codes = (await user.fresh())!.recoveryCodes();
    await actingAs(user).withSession(confirmed).delete(route('two-factor.disable'), { code: codes[0] });

    expect(await accountLines(user)).toEqual(['Changed your password', 'Made new recovery codes', 'Turned off two-factor sign-in']);
});

test('a password reset from the email link is recorded, and so is asking for one', async () => {
    const user = await UserFactory.new().create({ email: 'sam@example.com' });

    await post(route('password.email'), { email: 'sam@example.com' });
    const token = await Password.broker().createToken(user);
    await post(route('password.update'), { token, email: 'sam@example.com', password: 'new-Password-123', password_confirmation: 'new-Password-123' });

    expect(await accountLines(user)).toEqual(['Password reset link sent', 'Reset your password from an email link']);
});

test('profile, picture, connected accounts and the MCP terms are recorded once each', async () => {
    Storage.fake('public');
    const user = await UserFactory.new().create({ name: 'Sam', email: 'sam@example.com' });
    await user.socialAccounts().create({ provider: 'github', provider_id: '9', email: 'sam@example.com' });

    await actingAs(user).call('POST', route('profile.avatar.update'), {}, {}, { avatar: UploadedFile.fake().image('me.png') });
    await actingAs(user).delete(route('profile.avatar.destroy'));
    await actingAs(user).delete(route('profile.avatar.destroy'));
    await actingAs(user).post(route('mcp-terms.accept'), { accepted: true });
    await actingAs(user).post(route('mcp-terms.accept'), { accepted: true });
    await actingAs(user).delete('/settings/connections/github');
    await actingAs(user).patch(route('profile.update'), { name: 'Sam', email: 'sam@example.com' });
    await actingAs(user).patch(route('profile.update'), { name: 'Samantha', email: 'sam@new.example.com', current_password: 'password' });

    expect(await accountLines(user)).toEqual([
        'Changed your profile picture',
        'Removed your profile picture',
        'Accepted the MCP terms',
        'Disconnected GitHub',
        'Changed your name to Samantha',
        'Changed your email to sam@new.example.com',
    ]);
    expect(((await AccountEvent.query().where('event', 'email.changed').sole()).meta as Record<string, unknown>).from).toBe('sam@example.com');
});

test('a deleted account keeps its history for us, by email', async () => {
    const user = await UserFactory.new().create({ email: 'sam@example.com' });

    await actingAs(user).delete(route('profile.destroy'), { password: 'password' });

    const deleted = await AccountEvent.query().where('event', 'account.deleted').sole();
    expect(await User.query().find(user.id)).toBeNull();
    expect(deleted.user_id).toBeNull();
    expect(deleted.email).toBe('sam@example.com');
});

test('a change made while viewing as someone is theirs as Support, and in the admin log as the admin', async () => {
    Storage.fake('public');
    const sam = await UserFactory.new().create({ name: 'Sam' });
    const boss = await securityAdmin();
    await actingAs(boss).post(viewAsUrl(sam), { reason: 'Helping' });

    await call('POST', route('profile.avatar.update'), {}, {}, { avatar: UploadedFile.fake().image('me.png') });

    const event = await AccountEvent.query().sole();
    expect((await AccountEvent.forPerson(sam))[0]).toMatchObject({ text: 'Changed your profile picture', by: 'ServerOS Support', ip: null });
    expect(event.staff_name).toBe('Boss');
    expect(event.impersonation_session_id).not.toBeNull();
    const copy = await AdminAction.query().where('action', 'viewas.write').sole();
    expect(copy.meta).toMatchObject({ action: 'account.avatar.changed', what: 'changed their profile picture' });
});

test('signed-in devices leave out staff viewing as you, and sign out one or all the others', async () => {
    const user = await UserFactory.new().create({ remember_token: 'old-token' });
    await storedSession(user, 'a'.repeat(40), MAC_CHROME);
    await storedSession(user, 'b'.repeat(40), IPHONE_SAFARI);
    await storedSession(user, 'c'.repeat(40), MAC_CHROME, { impersonator_id: 1 });
    await db()
        .insertInto('sessions')
        .values({ id: 'd'.repeat(40), user_id: user.id, ip_address: '203.0.113.9', user_agent: MAC_CHROME, payload: Buffer.from('eyJiv...not json').toString('base64'), last_activity: now().getTimestamp() })
        .execute();

    (await actingAs(user).withSession({ 'auth.password_confirmed_at': Math.floor(Date.now() / 1000) }).get(route('security.edit'))).assertInertia((page) =>
        page.has('devices', 2).where('devices.0.device', 'Chrome on macOS').where('devices.1.device', 'Safari on iOS').where('devices.0.current', false),
    );
    const key = crypto
        .createHmac('sha256', String(readConfig('app.key')))
        .update('b'.repeat(40))
        .digest('hex')
        .slice(0, 32);

    await actingAs(user).delete(`/settings/sessions/${key}`);
    const ids = (await db().selectFrom('sessions').select('id').execute()).map((r) => r.id as string);
    expect([...ids].sort()).toEqual(['a'.repeat(40), 'c'.repeat(40), 'd'.repeat(40)]);
    expect((await user.fresh())!.remember_token).not.toBe('old-token');

    await actingAs(user).delete('/settings/sessions');
    expect(Number(((await db().selectFrom('sessions').select((eb) => eb.fn.countAll().as('n')).executeTakeFirst()) as { n: unknown }).n)).toBe(0);
    expect(await accountLines(user)).toEqual(['Signed out Safari on iOS', 'Signed out every other device']);
});

test('staff viewing as someone can’t see or sign out their devices', async () => {
    const sam = await UserFactory.new().create();
    await storedSession(sam, 'a'.repeat(40), MAC_CHROME);
    await actingAs(await securityAdmin()).post(viewAsUrl(sam), { reason: 'Helping' });

    (await del('/settings/sessions')).assertForbidden();
    (await del('/settings/connections/github')).assertForbidden();

    expect(Number(((await db().selectFrom('sessions').select((eb) => eb.fn.countAll().as('n')).executeTakeFirst()) as { n: unknown }).n)).toBe(1);
});

test('sign-ins, failed ones and signing out are in what staff see of someone', async () => {
    const sam = await UserFactory.new().create({ email: 'sam@example.com' });
    await post(route('login.store'), { email: 'sam@example.com', password: 'wrong' });
    await post(route('login.store'), { email: 'sam@example.com', password: 'password' });
    await post(route('logout'));

    const staff = await AccountEvent.forStaff(sam);
    expect(staff[0].text).toBe('Signed out');
    expect(staff[2].text).toBe('Sign-in failed: wrong password');
    expect((await AccountEvent.query().where('event', 'signin.failed').sole()).email).toBe('sam@example.com');
});

test('a year is kept, and failed sign-ins for 90 days', async () => {
    const user = await UserFactory.new().create();
    const at = (event: string, days: number) => AccountEvent.query().create({ user_id: user.id, event, created_at: now().subDays(days) });
    await at('signin', 300);
    await at('signin', 400);
    await at('signin.failed', 60);
    await at('signin.failed', 100);

    await artisan('logs:prune').assertSuccessful();

    expect((await AccountEvent.query().orderBy('id').pluck('event')) as string[]).toEqual(['signin', 'signin.failed']);
});

test('every Fortify and passkey route that changes something says what it records', () => {
    const vendor = allRoutes()
        .filter((r) => r.methods.some((m) => m !== 'GET' && m !== 'HEAD') && !r.action.startsWith('App\\') && r.name !== null)
        .filter((r) => r.action.startsWith('Laravel\\Fortify\\') || r.action.startsWith('Laravel\\Passkeys\\'))
        .map((r) => r.name as string);

    expect(vendor.filter((name) => !(name in RecordAccountEvents.VENDOR_ROUTES))).toEqual([]);
    expect(vendor).not.toHaveLength(0);
});
