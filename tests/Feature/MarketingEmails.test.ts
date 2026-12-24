/** tests/Feature/MarketingEmailsTest.php */
import { expect, test } from 'vitest';
import { UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, freezeTime, get, now, post, put, route } from '@tests/harness';
import { Auth } from '@/server/auth';
import { db } from '@/server/db';
import { Unsubscribes } from '@/server/mail/Unsubscribes';
import { AccountEvent } from '@/server/models/AccountEvent';
import { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { AccountEventLine } from '@/server/support/Audit/AccountEventLine';

const URL = '/settings/profile/marketing-emails';

async function marketingSignUp(extra: Record<string, unknown> = {}): Promise<User> {
    await post(route('register.store'), {
        name: 'Test User',
        email: 'test@example.com',
        password: 'password',
        password_confirmation: 'password',
        ...extra,
    });

    return (await User.query().where('email', 'test@example.com').sole()) as User;
}

async function memberOfWorkspace(): Promise<[User, Workspace]> {
    const user = await UserFactory.new().create();
    const workspace = await WorkspaceFactory.new().create();
    await workspace.members().attach(user, { role: 'member' });

    return [user, workspace];
}

test('signing up says no to ServerOS emails unless the box is ticked', async () => {
    const user = await marketingSignUp();

    expect(user.marketing_emails_at).toBeNull();
    expect(await AccountEvent.query().where('event', 'like', 'marketing_emails.%').exists()).toBe(false);
});

test('ticking the box at sign-up says yes, and keeps when and where in the account history', async () => {
    freezeTime();

    const user = await marketingSignUp({ marketing_emails: '1' });

    expect(user.marketing_emails_at?.getTimestamp()).toBe(now().getTimestamp());
    const event = await AccountEvent.query().where('user_id', user.id).where('event', 'marketing_emails.on').sole();
    expect(event.meta).toMatchObject({ from: 'signup' });
});

test('a self-hosted panel never asks, and ignores the field', async () => {
    config({ 'serveros.edition': 'self-hosted' });
    await db().updateTable('install_identity').set({ set_up_at: now().toDateTimeString() } as never).where('id', '=', 1).execute();

    (await get(route('register'))).assertOk().assertInertia((page) => page.component('auth/Register').where('selfHosted', true));

    const user = await marketingSignUp({ marketing_emails: '1' });

    expect(user.marketing_emails_at).toBeNull();
});

test('the profile shows the setting, and it turns on and off', async () => {
    const [user, workspace] = await memberOfWorkspace();

    (await actingAs(user).get(workspace.url() + '/settings/profile')).assertOk().assertInertia((page) => page.component('workspace/settings/Profile').where('marketingEmails', false));

    (await actingAs(user).from('/settings/profile').put(URL, { on: true })).assertRedirect('/settings/profile');
    expect((await user.refresh()).marketing_emails_at).not.toBeNull();

    (await actingAs(user).get(workspace.url() + '/settings/profile')).assertInertia((page) => page.where('marketingEmails', true));

    (await actingAs(user).put(URL, { on: false })).assertRedirect();
    expect((await user.refresh()).marketing_emails_at).toBeNull();
    expect(await AccountEvent.query().where('user_id', user.id).orderBy('id').pluck('event')).toEqual(['marketing_emails.on', 'marketing_emails.off']);
});

test('saying yes again keeps the first time they did', async () => {
    const user = await UserFactory.new().create();
    await user.forceFill({ marketing_emails_at: now().subMonth() }).save();
    const first = (await user.refresh()).marketing_emails_at!.getTimestamp();

    (await actingAs(user).put(URL, { on: true })).assertRedirect();

    expect((await user.refresh()).marketing_emails_at?.getTimestamp()).toBe(first);
    expect(await AccountEvent.query().where('user_id', user.id).exists()).toBe(false);
});

test('only on or off is accepted, and guests cannot change it', async () => {
    const user = await UserFactory.new().create();

    (await actingAs(user).put(URL, { on: 'sometimes' })).assertSessionHasErrors('on');
    expect((await user.refresh()).marketing_emails_at).toBeNull();

    await Auth.logout();
    (await put(URL, { on: true })).assertRedirect();
    expect((await user.refresh()).marketing_emails_at).toBeNull();
});

test('a self-hosted panel has no such setting', async () => {
    config({ 'serveros.edition': 'self-hosted' });
    const [user, workspace] = await memberOfWorkspace();

    (await actingAs(user).get(workspace.url() + '/settings/profile')).assertInertia((page) => page.where('marketingEmails', null));

    (await actingAs(user).put(URL, { on: true })).assertNotFound();
    expect((await user.refresh()).marketing_emails_at).toBeNull();
});

test('unsubscribing from every email ends the yes', async () => {
    const user = await UserFactory.new().create({ email: 'Someone@Example.com' });
    await user.forceFill({ marketing_emails_at: now() }).save();

    await Unsubscribes.add('someone@example.com');

    expect((await user.refresh()).marketing_emails_at).toBeNull();
    const event = await AccountEvent.query().where('user_id', user.id).where('event', 'marketing_emails.off').sole();
    expect(event.meta).toMatchObject({ from: 'unsubscribe' });
});

test('the account history says what changed', async () => {
    const user = await UserFactory.new().create();

    await actingAs(user).put(URL, { on: true });

    const event = (await AccountEvent.query().where('user_id', user.id).sole()) as AccountEvent;
    expect(AccountEventLine.text(event)).toBe('Turned on emails about ServerOS updates and offers');
});
