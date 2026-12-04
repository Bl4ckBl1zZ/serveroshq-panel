/** tests/Feature/StatusSubscriptionsTest.php */
import crypto from 'node:crypto';
import { expect, test } from 'vitest';
import { db } from '@/server/db';
import { Plan } from '@/server/enums/Plan';
import { now } from '@/server/laravel/clock';
import { Str } from '@/server/laravel/str';
import { Mail, Unsubscribes } from '@/server/mail';
import { StatusPageUpdate } from '@/server/mail/StatusPageUpdate';
import { StatusSubscribeConfirm } from '@/server/mail/StatusSubscribeConfirm';
import type { Machine } from '@/server/models/Machine';
import { Monitor } from '@/server/models/Monitor';
import { StatusPage } from '@/server/models/StatusPage';
import { StatusSubscriber } from '@/server/models/StatusSubscriber';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { WorkspaceStatusPage } from '@/server/models/WorkspaceStatusPage';
import { MonitorRunner } from '@/server/support/Monitors/MonitorRunner';
import { ProbeResult } from '@/server/support/Monitors/ProbeResult';
import { StatusIncidents } from '@/server/support/StatusPages/StatusIncidents';
import { MachineFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, get, post, postJson, route } from '@tests/harness';

async function subscriptionsSetup(): Promise<[Workspace, Machine, StatusPage, WorkspaceStatusPage, Monitor]> {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Business).create();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'Web One' });
    await machine.forceFill({ uid: crypto.randomUUID(), last_seen_at: now(), inventory: { scanned_at: now().getTimestamp(), complete: true, listeners: [], services: [] } }).save();
    const page = new StatusPage({ slug: 'web-one', title: 'Shop status', enabled: true, public: true, show_uptime: true, include_new: true, services: [] });
    page.machine_id = machine.id;
    await page.save();
    const fleet = new WorkspaceStatusPage({ slug: 'acme', enabled: true, public: true, show_uptime: true });
    fleet.workspace_id = workspace.id;
    await fleet.save();
    const monitor = (await workspace.monitors().create({ machine_id: machine.id, name: 'Shop', type: 'http', url: 'https://shop.example.com/', interval_seconds: 60, timeout_seconds: 10, status: 'up' })) as Monitor;

    return [workspace, machine, page, fleet, monitor];
}

async function confirmedSubscriber(page: StatusPage | WorkspaceStatusPage, email: string): Promise<StatusSubscriber> {
    return (await page.subscribers().create({ email, token: Str.random(48), confirmed_at: now() })) as StatusSubscriber;
}

const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;

test('a visitor subscribes, confirms from the email, and the page offers it', async () => {
    Mail.fake();
    const [, , page] = await subscriptionsSetup();

    (await get('/status/web-one')).assertInertia((p) =>
        p.where('subscribeUrl', route('status.show', { slug: 'web-one' }) + '/subscribe').where('feedUrl', route('status.show', { slug: 'web-one' }) + '/feed.atom'),
    );

    (await postJson('/status/web-one/subscribe', { email: 'Ada@Example.com' })).assertAccepted();
    const subscriber = (await page.subscribers().sole()) as StatusSubscriber;
    expect(subscriber.email).toBe('ada@example.com');
    expect(subscriber.confirmed_at).toBeNull();
    Mail.assertQueued(StatusSubscribeConfirm, (mail: StatusSubscribeConfirm) => mail.hasTo('ada@example.com') && mail.pageTitle === 'Shop status');

    (await postJson('/status/web-one/subscribe', { email: 'ada@example.com' })).assertAccepted();
    Mail.assertQueuedCount(1);

    (await get(`/status/web-one/subscribe/${subscriber.token}`)).assertOk().assertSee('You’re subscribed');
    expect((await subscriber.fresh())!.confirmed_at).not.toBeNull();
    (await get('/status/web-one/subscribe/not-a-token')).assertNotFound();
});

test('private pages and pages that are off can’t be subscribed to', async () => {
    const [, , page] = await subscriptionsSetup();
    await page.update({ public: false });
    (await postJson('/status/web-one/subscribe', { email: 'ada@example.com' })).assertNotFound();
    (await get('/status/acme/feed.atom')).assertOk();
    await page.update({ public: true, enabled: false });
    (await postJson('/status/web-one/subscribe', { email: 'ada@example.com' })).assertNotFound();
});

test('a full page turns new subscribers away', async () => {
    Mail.fake();
    const [workspace, , page] = await subscriptionsSetup();
    await workspace.forceFill({ plan: Plan.Pro }).save();
    const limit = Plan.statusSubscriberLimit(Plan.Pro);
    const rows = Array.from({ length: limit }, (_, i) => ({
        subscribable_type: 'App\\Models\\StatusPage',
        subscribable_id: page.id,
        email: `p${i + 1}@example.com`,
        token: Str.random(48),
        created_at: now(),
        updated_at: now(),
    }));
    for (let i = 0; i < rows.length; i += 200) {
        await db().insertInto('status_subscribers').values(rows.slice(i, i + 200) as never).execute();
    }

    (await postJson('/status/web-one/subscribe', { email: 'late@example.com' })).assertConflict();
});

test('incidents email confirmed subscribers once each, never the unconfirmed or unsubscribed', async () => {
    Mail.fake();
    const [workspace, machine, page, fleet] = await subscriptionsSetup();
    const owner = await ownerOf(workspace);
    await confirmedSubscriber(page, 'both@example.com');
    await confirmedSubscriber(fleet, 'both@example.com');
    await confirmedSubscriber(fleet, 'fleet@example.com');
    await confirmedSubscriber(page, 'gone@example.com');
    await Unsubscribes.add('gone@example.com');
    await page.subscribers().create({ email: 'pending@example.com', token: Str.random(48) });

    const incident = await StatusIncidents.open(workspace, machine, owner, 'Checkout is failing', 'major', 'investigating', 'Looking into it.');
    Mail.assertQueued(StatusPageUpdate, 2);
    Mail.assertQueued(StatusPageUpdate, (mail: StatusPageUpdate) => mail.hasTo('both@example.com') && mail.subjectLine === 'Checkout is failing' && mail.state === 'Investigating');
    Mail.assertQueued(StatusPageUpdate, (mail: StatusPageUpdate) => mail.hasTo('fleet@example.com'));

    await StatusIncidents.update(incident, owner, 'resolved', 'Fixed.');
    Mail.assertQueued(StatusPageUpdate, (mail: StatusPageUpdate) => mail.subjectLine === 'Resolved: Checkout is failing');

    Mail.fake();
    await StatusIncidents.open(workspace, null, owner, 'Slow emails', 'degraded', 'monitoring', 'Late.');
    Mail.assertQueued(StatusPageUpdate, 2);
    Mail.assertQueued(StatusPageUpdate, (mail: StatusPageUpdate) => mail.hasTo('both@example.com') && mail.pageTitle === workspace.name);
});

test('a monitor the page shows going down and coming back emails subscribers, except in maintenance', async () => {
    Mail.fake();
    const [, machine, page, , monitor] = await subscriptionsSetup();
    await confirmedSubscriber(page, 'ada@example.com');
    const runner = MonitorRunner.make();
    const fresh = async () => (await Monitor.query().find(monitor.id)) as Monitor;

    for (let i = 0; i < Monitor.CONFIRM_AFTER; i++) await runner.apply(await fresh(), ProbeResult.fail('Timed out'));
    Mail.assertQueued(StatusPageUpdate, (mail: StatusPageUpdate) => mail.hasTo('ada@example.com') && mail.subjectLine === 'Shop is down');

    await runner.apply(await fresh(), new ProbeResult(true, 90, 200));
    Mail.assertQueued(StatusPageUpdate, (mail: StatusPageUpdate) => mail.subjectLine === 'Shop is back up');

    Mail.fake();
    await machine.forceFill({ maintenance_until: now().addHour() }).save();
    for (let i = 0; i < Monitor.CONFIRM_AFTER; i++) await runner.apply(await fresh(), ProbeResult.fail('Timed out'));
    Mail.assertNothingQueued();
});

test('unsubscribing asks first, and a one-click POST does it without a CSRF token', async () => {
    const [, , page] = await subscriptionsSetup();
    const subscriber = await confirmedSubscriber(page, 'ada@example.com');

    (await get(`/status/web-one/unsubscribe/${subscriber.token}`)).assertOk().assertSee('Stop emails from Shop status?', false);
    expect(await subscriber.fresh()).not.toBeNull();

    (await post(`/status/web-one/unsubscribe/${subscriber.token}`)).assertOk().assertSee('You’re unsubscribed', false);
    expect(await StatusSubscriber.query().count()).toBe(0);
    (await get(`/status/web-one/unsubscribe/${subscriber.token}`)).assertOk().assertSee('You’re unsubscribed', false);
});

test('an unsubscribe token only works on the status page it belongs to', async () => {
    const [, , page] = await subscriptionsSetup();
    const subscriber = await confirmedSubscriber(page, 'ada@example.com');

    (await get(`/status/acme/unsubscribe/${subscriber.token}`)).assertNotFound();
    (await post(`/status/acme/unsubscribe/${subscriber.token}`)).assertNotFound();
    expect(await subscriber.fresh()).not.toBeNull();

    (await get(`/status/web-one/unsubscribe/${subscriber.token}`)).assertOk().assertSee('Stop emails from Shop status?', false);
    (await post(`/status/web-one/unsubscribe/${subscriber.token}`)).assertOk().assertSee('You’re unsubscribed', false);
    expect(await subscriber.fresh()).toBeNull();
});

test('the feed lists incident updates as Atom', async () => {
    Mail.fake();
    const [workspace, machine] = await subscriptionsSetup();
    const incident = await StatusIncidents.open(workspace, machine, null, 'Checkout is failing', 'major', 'investigating', 'Looking into it.');
    await StatusIncidents.update(incident, null, 'resolved', 'Fixed & checked.');

    (await get('/status/web-one/feed.atom'))
        .assertOk()
        .assertHeader('Content-Type', 'application/atom+xml; charset=utf-8')
        .assertSee('<title>Resolved: Checkout is failing</title>', false)
        .assertSee('Fixed &amp; checked.', false)
        .assertSee('<title>Investigating: Checkout is failing</title>', false);
});

test('owners see how many people subscribed', async () => {
    const [workspace, machine, page, fleet] = await subscriptionsSetup();
    const owner = await ownerOf(workspace);
    await confirmedSubscriber(page, 'ada@example.com');
    await page.subscribers().create({ email: 'pending@example.com', token: Str.random(48) });
    await confirmedSubscriber(fleet, 'grace@example.com');
    const base = workspace.url();

    (await actingAs(owner).get(`${base}/machines/${machine.id}/settings/status`)).assertInertia((p) => p.where('statusPage.subscribers', 1));
    (await actingAs(owner).get(`${base}/settings/status-page`)).assertInertia((p) => p.where('page.subscribers', 1));
});
