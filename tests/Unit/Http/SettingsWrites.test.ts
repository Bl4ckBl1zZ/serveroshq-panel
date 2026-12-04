/**
 * The account settings writes the four ported Pest files don't reach (AvatarTest,
 * AccountSecurityTest and AccountEventsTest are the PHP specs; not ported here):
 * avatar upload/replace/remove, signing out devices, setting vs changing the
 * password, the email change mail and events, account deletion's other rules,
 * and the `settings` redirect / appearance page.
 */
import zlib from 'node:zlib';
import { expect, test } from 'vitest';
import { db } from '@/server/db';
import { key } from '@/server/http/controllers/Settings/SessionController';
import type { UploadedFile } from '@/server/http/Request';
import { AccountEvent } from '@/server/models/AccountEvent';
import { Notification } from '@/server/notifications';
import { EmailChanged } from '@/server/notifications/EmailChanged';
import { UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, assertAuthenticatedAs, route, Storage } from '@tests/harness';

function png(w: number, h: number): Uint8Array {
    const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
    const crc = (b: Buffer) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
    const chunk = (type: string, data: Buffer) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
    const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
    const raw = Buffer.alloc((w * 3 + 1) * h);
    return new Uint8Array(Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
}
const file = (name: string, bytes: Uint8Array): UploadedFile => ({ name, type: 'image/png', size: bytes.length, arrayBuffer: async () => bytes.slice().buffer, text: async () => Buffer.from(bytes).toString(), extension: () => name.split('.').pop()! });

test('avatar', async () => {
    Storage.fake('public');
    const user = await UserFactory.new().create();
    (await actingAs(user).call('POST', route('profile.avatar.update'), {}, {}, { avatar: file('me.jpeg', png(40, 40)) })).assertSessionHasNoErrors();
    const first = (await user.refresh()).avatar_path!;
    expect(first).toMatch(/^avatars\/[A-Za-z0-9]{40}\.png$/);
    Storage.disk('public').assertExists(first);
    (await actingAs(user).call('POST', route('profile.avatar.update'), {}, {}, { avatar: file('b.png', png(10, 10)) })).assertSessionHasNoErrors();
    Storage.disk('public').assertMissing(first);
    (await actingAs(user).delete(route('profile.avatar.destroy'))).assertRedirect();
    expect((await user.refresh()).avatar).toBeNull();
    (await actingAs(user).delete(route('profile.avatar.destroy'))).assertRedirect();
    (await actingAs(user).call('POST', route('profile.avatar.update'), {}, {}, { avatar: file('b.png', png(9000, 1)) })).assertSessionHasErrors('avatar');
    expect((await AccountEvent.query().where('user_id', user.id).orderBy('id').get()).map((e) => e.event)).toEqual(['avatar.changed', 'avatar.changed', 'avatar.removed']);
});

test('sessions', async () => {
    const user = await UserFactory.new().create({ remember_token: 'old' });
    const other = await UserFactory.new().create();
    const row = (id: string, uid: number) => ({ id, user_id: uid, ip_address: '1.2.3.4', user_agent: 'Firefox/1 Linux', payload: Buffer.from('{}').toString('base64'), last_activity: 1 });
    await db().insertInto('sessions').values([row('a'.repeat(40), user.id), row('c'.repeat(40), user.id), row('b'.repeat(40), other.id)]).execute();
    (await actingAs(user).delete(route('sessions.destroy', { key: key('a'.repeat(40)) }))).assertRedirect();
    (await actingAs(user).delete(route('sessions.destroy', { key: 'f'.repeat(32) }))).assertRedirect();
    (await actingAs(user).delete(route('sessions.destroy-others'))).assertRedirect();
    expect((await db().selectFrom('sessions').select('id').execute()).map((r) => r.id)).toEqual(['b'.repeat(40)]);
    const events = await AccountEvent.query().where('user_id', user.id).orderBy('id').get();
    expect(events.map((e) => e.meta)).toEqual([{ scope: 'one', device: 'Firefox on Linux' }, { scope: 'others', count: 1 }]);
    expect((await user.fresh())!.remember_token).not.toBe('old');
});

test('password set and change', async () => {
    const user = await UserFactory.new().withoutPassword().create();
    (await actingAs(user).put(route('user-password.update'), { password: 'new-password', password_confirmation: 'new-password' })).assertSessionHasNoErrors();
    (await actingAs(user).put(route('user-password.update'), { current_password: 'new-password', password: 'newer-password', password_confirmation: 'newer-password' })).assertSessionHasNoErrors();
    expect((await AccountEvent.query().where('user_id', user.id).orderBy('id').get()).map((e) => e.event)).toEqual(['password.set', 'password.changed']);
    await assertAuthenticatedAs(user);
});

test('email change', async () => {
    Notification.fake();
    const user = await UserFactory.new().create({ email: 'sam@example.com' });
    (await actingAs(user).patch(route('profile.update'), { name: 'Sam', email: 'eve@example.com' })).assertSessionHasErrors('current_password');
    (await actingAs(user).patch(route('profile.update'), { name: 'Sam', email: '  SAM@example.com ' })).assertSessionHasNoErrors();
    (await actingAs(user).patch(route('profile.update'), { name: 'Sam', email: 'sam@new.example.com', current_password: 'password' })).assertSessionHasNoErrors();
    expect((await user.fresh())!.email).toBe('sam@new.example.com');
    Notification.assertSentOnDemand(EmailChanged, (n: EmailChanged, _c: unknown, notifiable: { routes: Record<string, string> }) => notifiable.routes.mail === 'sam@example.com' && n.newEmail === 'sam@new.example.com');
    expect((await AccountEvent.query().where('user_id', user.id).orderBy('id').get()).map((e) => [e.event, e.meta])).toEqual([
        ['name.changed', { name: 'Sam' }],
        ['email.changed', { email: 'sam@new.example.com', from: 'sam@example.com' }],
    ]);
});

test('delete branches', async () => {
    const owner = await UserFactory.new().create();
    const ws = await WorkspaceFactory.new().create({ owner_id: owner.id, name: 'Acme' });
    const member = await UserFactory.new().create();
    if (!(await ws.members().whereKey(owner.id).exists())) await ws.members().attach(owner, { role: 'owner' });
    await ws.members().attach(member, { role: 'member' });
    (await actingAs(owner).from(route('profile.edit')).delete(route('profile.destroy'), { password: 'password' })).assertSessionHasErrors({ account: 'You own Acme, which other people are in. Delete it, or ask us to hand it over, before you delete your account.' });
    const social = await UserFactory.new().withoutPassword().create();
    (await actingAs(social).delete(route('profile.destroy'), {})).assertSessionHasErrors({ confirmation: 'Type your email to confirm.' });
    (await actingAs(social).delete(route('profile.destroy'), { confirmation: 'x@y.z' })).assertSessionHasErrors({ confirmation: 'That doesn’t match your email.' });
    (await actingAs(social).delete(route('profile.destroy'), { confirmation: social.email })).assertSessionHasNoErrors();
    expect(await social.fresh()).toBeNull();
});

test('settings pages', async () => {
    const user = await UserFactory.new().create();
    const r = await actingAs(user).get('/settings'); expect(r.status).toBe(302); expect(r.headers.get('location')).toBe('/settings/profile');
    (await actingAs(user).get('/settings/appearance')).assertOk().assertInertia((p) => p.component('settings/Appearance'));
    (await actingAs(user).get('/settings/profile')).assertInertia((p) => p.component('settings/Profile').where('mustVerifyEmail', true).where('hasPassword', true).where('status', null));
});
