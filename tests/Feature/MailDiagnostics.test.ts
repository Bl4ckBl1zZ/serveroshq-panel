/** tests/Feature/MailDiagnosticsTest.php */
import { beforeEach, expect, test } from 'vitest';
import { db } from '@/server/db';
import { Cache } from '@/server/laravel/cache';
import { app } from '@/server/laravel/container';
import { now } from '@/server/laravel/clock';
import { setConfig } from '@/server/laravel/config';
import { ArrayTransport } from '@/server/mail';
import { Activity } from '@/server/models/Activity';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { SelfHostedEntitlements } from '@/server/support/Entitlements/SelfHostedEntitlements';
import { UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs } from '@tests/harness';
import { report, settleReports } from '@/server/log';
import { Mail, TransportException } from '@/server/mail';
import { MailHealth } from '@/server/mail/MailHealth';
import { TestEmail } from '@/server/mail/TestEmail';
import { MailFailure } from '@/server/models';

beforeEach(async () => {
    setConfig({ 'serveros.edition': 'self-hosted' });
    app.forgetInstance('entitlements');
    app.instance('entitlements', new SelfHostedEntitlements());
    await db().updateTable('install_identity').set({ set_up_at: now() } as never).where('id', '=', 1).execute();
});

function mailSettingsUrl(workspace: Workspace, path: string): string {
    return workspace.url() + '/settings/' + path;
}

const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;

function brokenMailer(error = 'Connection could not be established with host "smtp.example.com:587"'): void {
    Mail.extend('broken', () => ({
        send(): never {
            throw new TransportException(error);
        },
        toString: () => 'broken',
    }));
    setConfig({ 'mail.mailers.smtp': { transport: 'broken', host: 'smtp.example.com', port: 587, password: 'hunter2-secret' } });
    setConfig({ 'mail.default': 'smtp' });
}

test('the install admin sees where email goes, when it last worked and what failed', async () => {
    const workspace = await WorkspaceFactory.new().create();
    setConfig({ 'mail.default': 'smtp', 'mail.mailers.smtp.host': 'smtp.example.com', 'mail.mailers.smtp.port': 587, 'mail.from.address': 'panel@example.com' });
    await MailFailure.query().create({ mailer: 'smtp', error: 'Expected response code 250 but got 554' });

    (await actingAs(await ownerOf(workspace)).get(mailSettingsUrl(workspace, 'general'))).assertInertia((page) =>
        page
            .where('mailHealth.mailer', 'smtp')
            .where('mailHealth.delivers', true)
            .where('mailHealth.routes.0.host', 'smtp.example.com:587')
            .where('mailHealth.from', 'panel@example.com')
            .where('mailHealth.failures.0.error', 'Expected response code 250 but got 554')
            .has('mailHealth.failures', 1),
    );
});

test('a failover mailer lists each mailer it tries', async () => {
    const workspace = await WorkspaceFactory.new().create();
    setConfig({ 'mail.default': 'failover', 'mail.mailers.failover.mailers': ['resend', 'brevo'] });

    (await actingAs(await ownerOf(workspace)).get(mailSettingsUrl(workspace, 'general'))).assertInertia((page) =>
        page.where('mailHealth.transport', 'failover').where('mailHealth.routes.0.mailer', 'resend').where('mailHealth.routes.1.mailer', 'brevo').where('mailHealth.delivers', true),
    );
});

test('the log mailer is reported as not sending', async () => {
    const workspace = await WorkspaceFactory.new().create();
    setConfig({ 'mail.default': 'log' });

    (await actingAs(await ownerOf(workspace)).get(mailSettingsUrl(workspace, 'general'))).assertInertia((page) => page.where('mailHealth.delivers', false));
});

test('a test email goes to the admin who asked, and counts as the last send', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    const transport = new ArrayTransport();
    Mail.extend('memory', () => transport);
    setConfig({ 'mail.mailers.memory': { transport: 'memory' } });
    setConfig({ 'mail.default': 'memory' });

    (await actingAs(owner).post(mailSettingsUrl(workspace, 'mail/test'))).assertRedirect().assertSessionHasNoErrors();

    expect(transport.messages()).toHaveLength(1);
    expect(transport.messages()[0].getEnvelope().getRecipients()[0].getAddress()).toBe(owner.email);
    expect((await MailHealth.props()).lastSentAt).not.toBeNull();
    expect(await MailFailure.query().count()).toBe(0);
    expect((await Activity.query().where('action', 'panel.mail_test').sole()).meta).toMatchObject({ failed: false });
});

test('a last send time cached as a string still counts as sent', async () => {
    setConfig({ 'mail.default': 'smtp' });
    await Cache.put('mail-health:last-sent', String(now().getTimestamp()), now().addHour());

    expect((await MailHealth.props()).lastSentAt).not.toBeNull();
});

test('a test email that fails shows the error and is kept in recent failures, without the password', async () => {
    const workspace = await WorkspaceFactory.new().create();
    brokenMailer('Failed to authenticate with password "hunter2-secret"');

    (await actingAs(await ownerOf(workspace)).post(mailSettingsUrl(workspace, 'mail/test'))).assertSessionHasErrors({
        mail: 'The test email wasn’t sent: Failed to authenticate with password "[hidden]"',
    });

    const failure = (await MailFailure.query().sole()) as unknown as { mailer: string; error: string };
    expect(failure.mailer).toBe('smtp');
    expect(failure.error).toBe('Failed to authenticate with password "[hidden]"');
    expect((await Activity.query().where('action', 'panel.mail_test').sole()).meta).toMatchObject({ failed: true });
});

test('an email that fails anywhere in the panel is kept in recent failures', async () => {
    brokenMailer();

    try {
        await Mail.to('someone@example.com').send(new TestEmail());
    } catch (e) {
        if (!(e instanceof TransportException)) throw e;
        report(e);
    }
    await settleReports();

    expect(((await MailFailure.query().sole()) as unknown as { error: string }).error).toContain('smtp.example.com:587');
});

test('only the newest failures are kept', async () => {
    for (let i = 1; i <= MailHealth.KEEP + 5; i++) {
        await MailHealth.record(new TransportException(`failure ${i}`));
    }

    expect(await MailFailure.query().count()).toBe(MailHealth.KEEP);
    expect(await MailFailure.query().min('error')).not.toBe('failure 1');
    expect((await MailHealth.props()).failures).toHaveLength(MailHealth.SHOWN);
    expect((await MailHealth.props()).failures[0].error).toBe(`failure ${MailHealth.KEEP + 5}`);
});

test('people who don’t run the install can’t see email settings or send a test', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const admin = await UserFactory.new().create();
    await workspace.members().attach(admin, { role: 'admin' });
    Mail.fake();

    (await actingAs(admin).get(mailSettingsUrl(workspace, 'general'))).assertInertia((page) => page.where('mailHealth', null));
    (await actingAs(admin).post(mailSettingsUrl(workspace, 'mail/test'))).assertNotFound();

    Mail.assertNothingSent();
});

test('ServerOS Cloud doesn’t show the panel’s email settings', async () => {
    setConfig({ 'serveros.edition': 'cloud' });
    const workspace = await WorkspaceFactory.new().create();
    Mail.fake();

    (await actingAs(await ownerOf(workspace)).get(mailSettingsUrl(workspace, 'general'))).assertInertia((page) => page.where('mailHealth', null));
    (await actingAs(await ownerOf(workspace)).post(mailSettingsUrl(workspace, 'mail/test'))).assertNotFound();

    Mail.assertNothingSent();
});
