/**
 * tests/Feature/BrandMailTest.php
 */
import { expect, test } from 'vitest';
import { StatusPage, StatusSubscriber, User } from '@/server/models';
import { StatusPageUpdate } from '@/server/mail/StatusPageUpdate';
import { StatusSubscribeConfirm } from '@/server/mail/StatusSubscribeConfirm';
import { ResetPassword, VerifyEmail } from '@/server/notifications/auth';
import { MonitorAlert } from '@/server/notifications/MonitorAlert';
import { WeeklySummaryMail } from '@/server/notifications/WeeklySummaryMail';
import { UserFactory } from '@tests/factories';

function brandUser(): User {
    return new User({ name: 'Sam Carter', email: 'sam@acme.dev' });
}

test('the account emails are the designed ones', async () => {
    const verify = String((await new VerifyEmail().toMail(await UserFactory.new().unverified().create())).render());
    expect(verify).toContain('Confirm your email');
    expect(verify).toContain('images/email/logo-ink.png');
    expect(verify).toContain('The link works for an hour.');

    const reset = await new ResetPassword('tok123').toMail(brandUser());
    expect(reset.subjectValue).toBe('Reset your ServerOS password');
    const html = String(reset.render());
    expect(html).toContain('Reset your password');
    expect(html).toContain('reset-password/tok123');
});

test('alerts are red when something’s wrong and green when it’s fixed', () => {
    const down = String(new MonitorAlert('Shop is down', ['https://shop.test', 'Timed out.'], 'https://acme.test/monitors/1', true, 'Open the monitor', 1).toMail(brandUser()).render());
    const up = String(new MonitorAlert('Shop is back up', ['https://shop.test', 'Back after 3 minutes down.'], 'https://acme.test/monitors/1', false, 'Open the monitor', 1).toMail(brandUser()).render());

    expect(down).toContain('#E5484D');
    expect(down).toContain('Alert');
    expect(down).toContain('Timed out.');
    expect(down).toContain('Stop alert emails from this workspace');
    expect(up).toContain('#30A46C');
    expect(up).toContain('Resolved');
    expect(up).toContain('Back after 3 minutes down.');
});

test('the weekly summary puts each section in a table, uptime as name and figure', () => {
    const html = String(
        new WeeklySummaryMail(
            'Acme',
            {
                headline: 'No downtime this week',
                sections: [
                    { title: 'Uptime', lines: ['Shop: 99.9% up, down 1 time for 2 minutes'] },
                    { title: 'Needs attention', lines: ['Nothing right now.'] },
                ],
            },
            'https://acme.test',
            1,
        )
            .toMail(brandUser())
            .render(),
    );

    expect(html).toContain('No downtime this week');
    expect(html).toContain('Shop');
    expect(html).toContain('99.9% up, down 1 time for 2 minutes');
    expect(html).toContain('#AD5700');
    expect(html).toContain('Stop the weekly summary');
});

test('status page emails carry the page’s name, not ours, and say where things stand', async () => {
    const page = new StatusPage({ slug: 'acme' });
    const subscriber = new StatusSubscriber({ email: 'sam@acme.dev' }).forceFill({ token: 'tok' }).setRelation('subscribable', page);

    const confirm = await new StatusSubscribeConfirm(subscriber, 'Acme status').render();
    const update = await new StatusPageUpdate(subscriber, 'Acme status', 'Checkout errors', 'Checkout errors', 'Resolved', 'All fixed.').render();

    expect(confirm).toContain('Confirm updates');
    expect(confirm).toContain('Sent by ServerOS for Acme status.');
    expect(confirm).not.toContain('images/email/logo-ink.png');
    expect(confirm).not.toContain('One panel for the servers you already rent');
    expect(update).toContain('Resolved');
    expect(update).toContain('#30A46C');
    expect(update).toContain('All fixed.');
    expect(update).toContain('Unsubscribe');
});
