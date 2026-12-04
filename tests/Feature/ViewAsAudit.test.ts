/** tests/Feature/ViewAsAuditTest.php. */
import crypto from 'node:crypto';
import { expect, test } from 'vitest';
import { artisan } from '@/server/console/kernel';
import { LOCALE_COOKIE } from '@/server/http/middleware/app/SetLocale';
import { Http } from '@/server/httpClient';
import { now, nowMs, travelTo } from '@/server/laravel/clock';
import { config as readConfig } from '@/server/laravel/config';
import { AccountEvent } from '@/server/models/AccountEvent';
import { Activity } from '@/server/models/Activity';
import { AdminAction } from '@/server/models/AdminAction';
import { DaemonJob } from '@/server/models/DaemonJob';
import { LogicException } from '@/server/models/exceptions';
import { ImpersonationSession } from '@/server/models/ImpersonationSession';
import type { Machine } from '@/server/models/Machine';
import { User } from '@/server/models/User';
import { Workspace } from '@/server/models/Workspace';
import { WorkspaceInvitation } from '@/server/models/WorkspaceInvitation';
import { AnonymousNotifiable } from '@/server/notifications/Notification';
import { Notification } from '@/server/notifications/NotificationManager';
import { WorkspaceInvitationSent } from '@/server/notifications/WorkspaceInvitationSent';
import { MachineFactory, UserFactory, WorkspaceFactory, WorkspaceInvitationFactory } from '@tests/factories';
import { actingAs, assertAuthenticatedAs, assertGuest, config, get, post, postJson, route, Storage, testClient, testRoute, travel, UploadedFile, viewAsUrl, withCookie } from '@tests/harness';
import { noContent } from '@/server/http/responses';
import { originOf } from '@/server/http/controllers/ActivityController';
import { ImpersonationView } from '@/server/models/ImpersonationView';
import { rawDb } from '@/server/orm/db';

const appUrl = () => String(readConfig('app.url')).replace(/\/+$/, '');

/** $this->freezeSecond(). */
function freezeSecond(): void {
    travelTo(Math.floor(nowMs() / 1000) * 1000);
}

async function viewAsSetup(): Promise<[User, Workspace, Machine, string]> {
    config({ 'daemon.commands_enabled': true, 'daemon.gateway_internal_url': 'http://127.0.0.1:8090', 'daemon.gateway_secret': 'test-gateway-secret' });
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202) });

    const boss = await UserFactory.new().admin().create({ name: 'Boss', email: 'boss@serveros.com' });
    const workspace = await WorkspaceFactory.new().create();
    await (await owner(workspace)).forceFill({ name: 'Sam' }).save();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1' });
    await machine
        .forceFill({
            uid: crypto.randomUUID(),
            last_seen_at: now(),
            inventory: {
                scanned_at: now().getTimestamp(),
                complete: true,
                listeners: [],
                services: [
                    {
                        key: 'docker:abc123def456', name: 'umami', kind: 'web', manager: 'compose',
                        status: 'running', ports: [3000], confidence: 90, details: { managed: 'true' },
                    },
                ],
            },
        })
        .save();

    return [boss, workspace, machine, `${workspace.url()}/machines/${machine.id}/services/docker:abc123def456/actions`];
}

async function owner(workspace: Workspace): Promise<User> {
    return (await User.query().find(workspace.owner_id))!;
}

test('a View as is kept from start to the way back', async () => {
    // Frozen to the second, so the 5 minutes below are exactly 300 seconds.
    // A real clock can tick past a second boundary between the two requests,
    // and minutes() rounds 301 seconds up to 6.
    freezeSecond();
    const [boss, workspace] = await viewAsSetup();
    const sam = await owner(workspace);

    (await actingAs(boss).post(viewAsUrl(sam), { reason: 'Their deploy fails' })).assertRedirect(route('dashboard'));
    const session = await ImpersonationSession.query().sole();
    expect(session.only(['admin_id', 'user_id', 'reason', 'admin_name', 'user_email'])).toStrictEqual({
        admin_id: boss.id, user_id: sam.id, reason: 'Their deploy fails', admin_name: 'Boss', user_email: sam.email,
    });
    expect(session.ended_at).toBeNull();

    travel(5).minutes();
    await post('/admin/return');
    await assertAuthenticatedAs(boss);

    await session.refresh();
    expect(session.ended_how).toBe('returned');
    expect(session.ended_at).not.toBeNull();
    expect(await AdminAction.query().orderBy('id').pluck('action')).toEqual(['user.impersonated', 'user.impersonation_ended']);
    expect((await AdminAction.query().where('action', 'user.impersonation_ended').sole()).meta).toStrictEqual({ as: 'Sam', how: 'returned', minutes: 5 });
    expect(await AdminAction.query().whereNull('impersonation_session_id').count()).toBe(0);

    expect(await Activity.query().count()).toBe(0);
});

test('a restart while viewing as someone reads as ServerOS Support to them, and names the admin to us', async () => {
    const [boss, workspace, , actions] = await viewAsSetup();
    const sam = await owner(workspace);

    await actingAs(boss).post(viewAsUrl(sam), { reason: 'Their deploy fails' });
    (await postJson(actions, { action: 'restart' })).assertAccepted();
    const session = await ImpersonationSession.query().sole();

    const entry = await Activity.query().sole();
    expect(entry.user_id).toBeNull();
    expect(entry.impersonation_session_id).toBe(session.id);
    expect(entry.actor_name).toBeNull();
    expect(entry.source).toBe('web');
    expect(entry.request_id).not.toBeNull();

    const job = await DaemonJob.query().sole();
    expect(job.impersonation_session_id).toBe(session.id);
    expect(await job.startedByName()).toBe('ServerOS Support');
    expect(((job.command as Record<string, Record<string, unknown>>).actor).name).toBe('ServerOS Support');

    const copy = await AdminAction.query().where('action', 'viewas.write').sole();
    expect(copy.admin_id).toBe(boss.id);
    expect(copy.impersonation_session_id).toBe(session.id);
    expect(copy.target_type).toBe('workspace');
    expect(copy.meta).toMatchObject({ action: 'service.restart', as: 'Sam', what: 'restarted umami', machine: 'web-1' });

    await post(`${appUrl()}/admin/return`);

    const page = await actingAs(sam).get(`${workspace.url()}/activity`);
    page.assertInertia((p) => p.where('entries.0.user', { name: 'ServerOS Support', avatar: null, support: true }).where('entries.0.verb', 'restarted'));
    expect(page.getContent()).not.toContain('Boss');
    expect(page.getContent()).not.toContain('boss@serveros.com');

    (await get(`${workspace.url()}/activity?who=people`)).assertInertia((p) => p.has('entries', 1));
    (await get(`${workspace.url()}/activity?who=system`)).assertInertia((p) => p.has('entries', 0));

    const csv = (await get(`${workspace.url()}/activity/export`)).getContent();
    expect(csv).toContain('ServerOS Support');
    expect(csv).not.toContain('Boss');
    expect(csv).not.toContain('boss@serveros.com');
});

test('what Sam does themselves is still theirs', async () => {
    const [, workspace, , actions] = await viewAsSetup();
    const sam = await owner(workspace);

    (await actingAs(sam).postJson(actions, { action: 'restart' })).assertAccepted();

    const entry = await Activity.query().sole();
    expect(entry.user_id).toBe(sam.id);
    expect(entry.impersonation_session_id).toBeNull();
    expect(entry.actor_name).toBe('Sam');
    expect((((await DaemonJob.query().sole()).command as Record<string, Record<string, unknown>>).actor).name).toBe(sam.email);
    expect(await AdminAction.query().count()).toBe(0);
});

test('signing out while viewing as someone ends the session', async () => {
    const [boss, workspace] = await viewAsSetup();

    await actingAs(boss).post(viewAsUrl(await owner(workspace)), { reason: 'Checking billing' });
    await post('/logout');

    expect((await ImpersonationSession.query().sole()).ended_how).toBe('signed_out');
    expect(await AdminAction.query().where('action', 'user.impersonation_ended').count()).toBe(1);
});

test('a View as whose admin is deleted ends as revoked, and the end still names them', async () => {
    const [boss, workspace] = await viewAsSetup();
    await actingAs(boss).post(viewAsUrl(await owner(workspace)), { reason: 'Helping' });
    await boss.delete();

    (await get(workspace.url())).assertRedirect(`${appUrl()}/login`);

    const session = await ImpersonationSession.query().sole();
    const end = await AdminAction.query().where('action', 'user.impersonation_ended').sole();
    expect(session.ended_how).toBe('admin_revoked');
    expect(end.admin_id).toBeNull();
    expect(await end.adminName()).toBe('Boss');
    expect(end.impersonation_session_id).toBe(session.id);
});

test('starting a View as leaves the person’s language alone', async () => {
    const [boss, workspace] = await viewAsSetup();
    await (await owner(workspace)).forceFill({ locale: 'en' }).save();

    await actingAs(boss).withCookie(LOCALE_COOKIE, 'de').post(viewAsUrl(await owner(workspace)), { reason: 'Helping' });

    expect((await owner(workspace)).locale).toBe('en');
});

test('a secret in a page’s address is not kept with the pages opened', async () => {
    const [boss, workspace] = await viewAsSetup();
    await WorkspaceInvitationFactory.new().for(await WorkspaceFactory.new().create()).withToken('plain-invitation-token').create();
    await actingAs(boss).post(viewAsUrl(await owner(workspace)), { reason: 'Helping' });

    (await get('/invitations/plain-invitation-token')).assertOk();

    expect((await ImpersonationView.query().where('route', 'invitations.show').sole()).parameters).toEqual({ token: '…' });
});

test('View as sessions are never edited or deleted from the app', async () => {
    const [boss, workspace] = await viewAsSetup();
    await actingAs(boss).post(viewAsUrl(await owner(workspace)), { reason: 'Helping' });
    const session = await ImpersonationSession.query().sole();

    await expect(session.update({ reason: 'Changed my mind' })).rejects.toThrow(LogicException);
    await expect(session.delete()).rejects.toThrow(LogicException);
});

test('a View as that goes quiet is closed as of when it was last used', async () => {
    const [boss, workspace] = await viewAsSetup();

    await actingAs(boss).post(viewAsUrl(await owner(workspace)), { reason: 'Checking billing' });
    const session = await ImpersonationSession.query().sole();
    const lastSeen = session.last_seen_at;

    travel(Math.trunc(Number(readConfig('session.lifetime'))) + 10).minutes();
    await artisan('view-as:close-stale').assertSuccessful();

    await session.refresh();
    expect(session.ended_how).toBe('expired');
    expect(session.ended_at!.equalTo(lastSeen)).toBe(true);
    expect(((await AdminAction.query().where('action', 'user.impersonation_ended').sole()).meta as Record<string, unknown>).how).toBe('expired');
});

test('pages opened while viewing as someone are noted by route, once a minute each', async () => {
    const [boss, workspace, machine] = await viewAsSetup();

    await actingAs(boss).post(viewAsUrl(await owner(workspace)), { reason: 'Checking billing' });
    const url = `${workspace.url()}/machines/${machine.id}`;
    (await get(url)).assertOk();
    (await get(url)).assertOk();
    (await get(`${workspace.url()}/activity`)).assertOk();
    travel(61).seconds();
    (await get(url)).assertOk();

    const views = await ImpersonationView.query().orderBy('id').get();
    expect(views.map((v) => v.route)).toEqual(['workspace.machines.show', 'workspace.activity.index', 'workspace.machines.show']);
    expect(views[0].parameters).toMatchObject({ machine: String(machine.id) });

    await post(`${appUrl()}/admin/return`);
    (await get(route('profile.edit'))).assertOk();
    expect(await ImpersonationView.query().count()).toBe(3);
});

test('someone who left is still named in the activity', async () => {
    const [, workspace, , actions] = await viewAsSetup();
    const ada = await UserFactory.new().create({ name: 'Ada' });
    await workspace.members().attach(ada, { role: 'admin' });

    (await actingAs(ada).postJson(actions, { action: 'restart' })).assertAccepted();
    await ada.delete();

    (await actingAs(await owner(workspace)).get(`${workspace.url()}/activity`)).assertInertia((p) => p.where('entries.0.user.name', 'Ada').where('entries.0.leads', false));
});

test('an entry nobody did keeps the IP and browser of whoever set it off out of the workspace', async () => {
    const [boss, workspace] = await viewAsSetup();
    await workspace.forceFill({ plan: null }).save();
    testRoute(
        'post',
        'test/extend-trial/{id}',
        async (req) => {
            const target = await Workspace.query().findOrFail(Number(req.routeParameter('id')));
            await Activity.system(target, 'plan.trial_extended', null, null, { days: 7, until: now().addDays(7).format('j M Y') });
            return noContent();
        },
        { middleware: ['web', 'auth', 'can:viewAdmin'] },
    );

    (await actingAs(boss).withHeader('User-Agent', 'Mozilla/5.0 (Macintosh) Chrome/155.0').post(`${appUrl()}/test/extend-trial/${workspace.id}`)).assertNoContent();

    const entry = await Activity.query().where('action', 'plan.trial_extended').sole();
    expect(entry.ip).toBeNull();
    expect(entry.user_agent).toBeNull();
    expect(entry.request_id).toBeNull();

    await rawDb().updateTable('activities').set({ ip: '203.0.113.9', user_agent: 'Mozilla/5.0 (Macintosh) Chrome/155.0' }).where('id', '=', entry.id).execute();
    const origin = originOf((await entry.fresh())!);
    expect(origin.ip).toBeNull();
    expect(origin.device).toBeNull();
    expect(origin.userAgent).toBeNull();

    const csv = (await testClient().flushHeaders().actingAs(await owner(workspace)).get(`${workspace.url()}/activity/export`)).getContent();
    expect(csv).not.toContain('203.0.113.9');
    expect(csv).not.toContain('Chrome/155.0');
});

test('an admin who loses their access while viewing as someone is signed out, and nothing more is theirs', async () => {
    const [boss, workspace, , actions] = await viewAsSetup();

    await actingAs(boss).post(viewAsUrl(await owner(workspace)), { reason: 'Their deploy fails' });
    await boss.forceFill({ is_admin: false }).save();

    (await postJson(actions, { action: 'restart' })).assertForbidden();

    await assertGuest();
    expect((await ImpersonationSession.query().sole()).ended_how).toBe('admin_revoked');
    expect(await Activity.query().count()).toBe(0);
    expect(await DaemonJob.query().count()).toBe(0);
});

test('the end of a View as is noted even when the account was deleted meanwhile', async () => {
    const [boss, workspace] = await viewAsSetup();
    const sam = await owner(workspace);

    await actingAs(boss).post(viewAsUrl(sam), { reason: 'Closing their account' });
    const session = await ImpersonationSession.query().sole();
    await sam.delete();
    await (await session.refresh()).finish('returned');

    const ended = await AdminAction.query().where('action', 'user.impersonation_ended').sole();
    expect(ended.target_id).toBeNull();
    expect(ended.meta).toMatchObject({ as: 'Sam', how: 'returned' });
});

test('an invitation sent while viewing as someone comes from ServerOS Support', async () => {
    const [boss, workspace] = await viewAsSetup();
    const fake = Notification.fake();

    await actingAs(boss).post(viewAsUrl(await owner(workspace)), { reason: 'Setting up their team' });
    (await post(workspace.url() + '/settings/invitations', { email: 'kim@example.com', role: 'admin' })).assertSessionHasNoErrors();

    const invitation = await WorkspaceInvitation.query().sole();
    expect(invitation.impersonation_session_id).not.toBeNull();
    expect(await invitation.inviterName()).toBe('ServerOS Support');
    let matched = false;
    for (const notification of fake.sent(new AnonymousNotifiable(), WorkspaceInvitationSent)) {
        const intro = (await notification.toMail()).introLines.join(' ');
        if (intro.includes('ServerOS Support invited you') && !intro.includes('Sam')) matched = true;
    }
    expect(matched, 'The expected [App\\Notifications\\WorkspaceInvitationSent] notification was not sent.').toBe(true);
});

test('staff history is kept two years, and a session something is still credited to stays', async () => {
    const [boss, workspace, machine] = await viewAsSetup();
    const sam = await owner(workspace);
    const session = async () =>
        (await ImpersonationSession.query().create({
            admin_id: boss.id, user_id: sam.id, admin_name: 'Boss', admin_email: 'boss@serveros.com',
            user_name: 'Sam', user_email: sam.email, reason: 'Old', started_at: now().subYears(3), last_seen_at: now().subYears(3), ended_at: now().subYears(3),
        })) as ImpersonationSession;
    const old = await session();
    const credited = await session();
    await ImpersonationView.query().create({ impersonation_session_id: old.id, route: 'workspace.home', created_at: now().subYears(3) });
    await DaemonJob.query().create({ id: crypto.randomUUID(), machine_id: machine.id, user_id: sam.id, impersonation_session_id: credited.id, kind: 'deploy', command: [], state: 'succeeded', log: [] });
    await AdminAction.record(boss, 'system.test_mail', null, { to: 'boss@serveros.com' });
    await rawDb().updateTable('admin_actions').set({ created_at: now().subYears(3).toDateTimeString() }).execute();
    await AdminAction.record(boss, 'system.test_mail', null, { to: 'boss@serveros.com' });
    const byActivity = await session();
    await Activity.query().create({ workspace_id: workspace.id, action: 'service.restart', subject: 'umami', impersonation_session_id: byActivity.id });
    const byEvent = await session();
    await AccountEvent.query().create({ user_id: sam.id, email: sam.email, event: 'avatar.changed', impersonation_session_id: byEvent.id });
    const byInvitation = await session();
    await WorkspaceInvitationFactory.new().for(workspace).create({ impersonation_session_id: byInvitation.id });
    const byAction = await session();
    await AdminAction.recordForSession(byAction, 'viewas.write', workspace, { action: 'workspace.rename', as: 'Sam', what: 'renamed the workspace to Acme' });

    await artisan('logs:prune').assertSuccessful();

    expect(await AdminAction.query().pluck('action')).toEqual(['system.test_mail', 'viewas.write']);
    expect([...(await ImpersonationSession.query().pluck<number>('id'))].sort()).toEqual([credited.id, byActivity.id, byEvent.id, byInvitation.id, byAction.id].sort());
    expect(await ImpersonationView.query().count()).toBe(0);
    expect(await (await DaemonJob.query().sole()).startedByName()).toBe('ServerOS Support');
});

test('the admin log reads in English whatever language the admin browses in', async () => {
    const [boss, workspace] = await viewAsSetup();
    const sam = await owner(workspace);
    const was = workspace.name;

    await actingAs(boss).withCookie(LOCALE_COOKIE, 'de').post(viewAsUrl(sam), { reason: 'Helping' });
    (await withCookie(LOCALE_COOKIE, 'de').patch(`${workspace.url()}/settings/general`, { name: 'Acme' })).assertRedirect();
    Storage.fake('public');
    (await withCookie(LOCALE_COOKIE, 'de').call('POST', route('profile.avatar.update'), {}, {}, { avatar: UploadedFile.fake().image('me.png') })).assertRedirect();

    const copies = await AdminAction.query().where('action', 'viewas.write').orderBy('id').get();
    expect(copies).toHaveLength(2);
    expect((copies[0].meta as Record<string, unknown>).what).toBe(`renamed the workspace to Acme (was ${was})`);
    expect((copies[1].meta as Record<string, unknown>).what).toBe('changed their profile picture');
});
