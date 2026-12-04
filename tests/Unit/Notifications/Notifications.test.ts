/**
 * Notifications: the mail channel (MailMessage and Mailable results), on-demand routes,
 * ShouldQueue -> SendQueuedNotifications, NotificationSent, the content of the ported
 * notifications, and Notification.fake's assertions.
 */
import { AssertionError } from 'node:assert';
import { describe, expect, it } from 'vitest';
import { config, setConfig } from '@/server/laravel/config';
import { now, travelTo } from '@/server/laravel/clock';
import { Event, NotificationSent } from '@/server/events';
import { ArrayTransport, Mail } from '@/server/mail';
import { TestEmail } from '@/server/mail/TestEmail';
import { Queue } from '@/server/queue';
import { AnonymousNotifiable, BaseNotification, MailMessage, Notification, notify, SendQueuedNotifications } from '@/server/notifications';
import { EmailChanged } from '@/server/notifications/EmailChanged';
import { VulnerabilityMail } from '@/server/notifications/VulnerabilityMail';
import { WeeklySummaryMail } from '@/server/notifications/WeeklySummaryMail';
import { WorkflowMessage } from '@/server/notifications/WorkflowMessage';

class Hello extends BaseNotification {
    static override phpClass = 'Tests\\Notifications\\Hello';
    constructor(public who = 'Ada') {
        super();
    }
    override via(): string[] {
        return ['mail'];
    }
    override toMail(): MailMessage {
        return new MailMessage().subject(`Hello ${this.who}`).line('First line.').action('Open', 'https://serveros.test/x').line('Last line.');
    }
}

class QueuedHello extends Hello {
    static override phpClass = 'Tests\\Notifications\\QueuedHello';
    static override shouldQueue = true;
}

class Silent extends Hello {
    static override phpClass = 'Tests\\Notifications\\Silent';
    override shouldSend(): boolean {
        return false;
    }
}

class SendsMailable extends BaseNotification {
    static override phpClass = 'Tests\\Notifications\\SendsMailable';
    override via(): string[] {
        return ['mail'];
    }
    override toMail(): TestEmail {
        return new TestEmail().to('direct@example.com');
    }
}

const person = (id = 1, email = 'ada@example.com') => ({ phpClass: 'App\\Models\\User', id, email, name: 'Ada Lovelace', getKey: () => id });
const sentMail = () => (Mail.mailer('array').getSymfonyTransport() as ArrayTransport).messages().map((m) => m.getOriginalMessage());

describe('the mail channel', () => {
    it('mails the notifiable at its email', async () => {
        setConfig({ 'mail.default': 'array', 'app.name': 'ServerOS' });
        await notify(person(), new Hello());
        const [email] = sentMail();
        expect(email.getTo()[0].getAddress()).toBe('ada@example.com');
        expect(email.getSubject()).toBe('Hello Ada');
        // Laravel's notifications::email with the app's layout (tests/Unit/Notifications/MarkdownMail.test.ts checks it against Laravel).
        expect(email.getTextBody()).toBe(
            `ServerOS: ${String(config('app.url'))}\n\n# Hello Ada\n\nFirst line.\n\nOpen: https://serveros.test/x\n\nLast line.\n\nRegards,\nServerOS\n\nIf the "Open" button doesn't work, copy this link into your browser: [https://serveros.test/x](https://serveros.test/x)\n\n© ${now().year} ServerOS. All rights reserved.\n`,
        );
        expect(email.getHtmlBody()).toContain('<a href="https://serveros.test/x" style="display: inline-block; font-size: 15px; line-height: 20px; font-weight: 600; color: #FFFFFF; text-decoration: none;">Open</a>');
    });

    it('sends on demand through Notification.route', async () => {
        setConfig({ 'mail.default': 'array' });
        await Notification.route('mail', 'sam@example.com').notify(new Hello('Sam'));
        await Notification.route('mail', { 'bo@example.com': 'Bo' }).notify(new Hello('Bo'));
        expect(sentMail().map((m) => m.getTo()[0].toString())).toEqual(['sam@example.com', '"Bo" <bo@example.com>']);
    });

    it('sends a Mailable returned by toMail as is', async () => {
        setConfig({ 'mail.default': 'array' });
        await notify(person(), new SendsMailable());
        expect(sentMail().map((m) => m.getTo()[0].getAddress())).toEqual(['direct@example.com']);
    });

    it('skips channels shouldSend refuses, and fires NotificationSent for the rest', async () => {
        setConfig({ 'mail.default': 'array' });
        Event.fake([NotificationSent]);
        await notify(person(), new Silent());
        await notify(person(), new Hello());
        expect(sentMail()).toHaveLength(1);
        Event.assertDispatchedTimes(NotificationSent, 1);
        Event.assertDispatched(NotificationSent, (e: NotificationSent) => e.channel === 'mail' && e.notification instanceof Hello);
    });

    it('queues ShouldQueue notifications, one job per notifiable and channel', async () => {
        Queue.fake();
        await Notification.send([person(1), person(2, 'bo@example.com')], new QueuedHello());
        Queue.assertPushed(SendQueuedNotifications, 2);
        Queue.assertPushed(SendQueuedNotifications, (job: SendQueuedNotifications) => job.channels?.[0] === 'mail' && job.notification instanceof QueuedHello);
        const ids = new Set(Queue.pushed(SendQueuedNotifications).map((job: SendQueuedNotifications) => job.notification.id));
        expect(ids.size).toBe(1);
    });

    it('runs queued notifications on the sync connection', async () => {
        setConfig({ 'mail.default': 'array', 'queue.default': 'sync' });
        await notify(person(), new QueuedHello());
        expect(sentMail().map((m) => m.getSubject())).toEqual(['Hello Ada']);
    });

    it('refuses the database channel, which is not ported', async () => {
        class Stored extends Hello {
            override via(): string[] {
                return ['database'];
            }
        }
        await expect(notify(person(), new Stored())).rejects.toThrow('The database notification channel is not ported');
        expect(() => new AnonymousNotifiable().route('database', 'x')).toThrow('The database channel does not support on-demand notifications.');
    });
});

describe('the app notifications', () => {
    it('WorkflowMessage: a paragraph per line, the workspace as sender, red when bad', () => {
        const mail = new WorkflowMessage('Deploy failed', 'The deploy broke.\n\nCheck the logs.', 'Acme', 'ops@acme.dev', true, 'https://serveros.com').toMail();
        expect(mail.subjectValue).toBe('Deploy failed');
        expect(mail.level).toBe('error');
        expect(mail.replyToValue).toEqual([['ops@acme.dev', 'Acme']]);
        expect(mail.introLines).toEqual([
            'The deploy broke.',
            'Check the logs.',
            'Sent by the workspace “Acme” with a [ServerOS](https://serveros.com) workflow. ServerOS didn’t write this message.',
        ]);
        expect(mail.salutationValue).toBe('Acme');
    });

    it('EmailChanged: tells the old address where mail goes now', () => {
        setConfig({ 'mail.support.address': 'help@serveros.test' });
        const mail = new EmailChanged('Ada', 'new@example.com').toMail();
        expect(mail.subjectValue).toBe('Your ServerOS email was changed');
        expect(mail.introLines[1]).toBe('If you didn’t do this, email help@serveros.test straight away and we’ll help you get your account back.');
        const { text } = mail.renderBodies();
        expect(text).toContain('Your email was changed\n\nThe email on your ServerOS account was changed to new@example.com.');
    });

    it('VulnerabilityMail: subject, advisory blocks and an alerts unsubscribe link', async () => {
        const finding = (cve: string, exploited = false) => ({ cve, title: null, severity: 'high', label: 'High', source: 'Ubuntu', fixedBy: 'openssl', exploited, url: 'https://x' });
        const one = new VulnerabilityMail('Acme', 7, [{ machine: 'web-1', findings: [finding('CVE-1'), finding('CVE-2', true)], lower: 1 }], 'https://serveros.test/updates', true);
        expect(one.subject()).toBe('Install today: a fix for an exploited vulnerability is waiting on web-1');
        expect(one.blocks()[0][1]).toBe(
            'We found 2 known vulnerabilities (CVEs) on your machine web-1 in Acme. Each one is fixed by an update that’s already waiting there, so installing updates is all it takes.',
        );
        expect(one.blocks()).toContainEqual(['p', 'The same updates also fix 1 lower-severity one.']);

        const mail = one.toMail(new AnonymousNotifiable().route('mail', 'ops@acme.dev'));
        expect(mail.viewData.unsubscribe).toMatchObject({ label: 'Stop these alerts' });
        const { html, text } = mail.renderBodies();
        expect(html).toContain('Install today');
        expect(text).toContain('- CVE-2: Exploited · High · Ubuntu');

        const two = new VulnerabilityMail('Acme', 7, [{ machine: 'a', findings: [finding('CVE-1')], lower: 0 }, { machine: 'b', findings: [finding('CVE-1')], lower: 0 }], 'u', false);
        expect(two.subject()).toBe('Security fixes are waiting on 2 machines');
        expect(VulnerabilityMail.shouldQueue).toBe(true);
    });

    it('WeeklySummaryMail: the week in words, and rows by section', () => {
        travelTo('2026-12-07T07:41:00Z');
        expect(WeeklySummaryMail.week()).toBe('30 November to 6 December');
        travelTo('2026-12-14T07:41:00Z');
        expect(WeeklySummaryMail.week()).toBe('7 to 13 December');
        expect(WeeklySummaryMail.row('Uptime', 'Shop: 99.9% up')).toEqual({ name: 'Shop', value: '99.9% up', dot: 'good', tone: 'good' });
        expect(WeeklySummaryMail.row('Uptime', 'Api: down 2 times')).toMatchObject({ dot: 'warn', tone: 'warn' });
        expect(WeeklySummaryMail.row('Needs attention', 'Nothing right now.')).toEqual({ name: 'Nothing right now.', dot: 'good' });
        expect(WeeklySummaryMail.row('Backups', 'No backups ran.')).toEqual({ name: 'No backups ran.', dot: 'warn' });
    });
});

describe('Notification.fake', () => {
    it('records instead of sending', async () => {
        Notification.fake();
        const ada = person(1);
        await notify(ada, new Hello('Ada'));
        await notify(ada, new QueuedHello('Ada'));
        await Notification.route('mail', 'sam@example.com').notify(new Hello('Sam'));

        Notification.assertSentTo(ada, Hello);
        Notification.assertSentTo(ada, Hello, (n: Hello, channels) => n.who === 'Ada' && channels.includes('mail'));
        Notification.assertSentTo(person(1), QueuedHello);
        Notification.assertSentToTimes(ada, Hello, 1);
        Notification.assertNotSentTo(person(2), Hello);
        Notification.assertSentOnDemand(Hello, (n: Hello, _c, notifiable: AnonymousNotifiable) => notifiable.routes.mail === 'sam@example.com');
        Notification.assertSentOnDemandTimes(Hello, 1);
        Notification.assertSentTimes(Hello, 2);
        Notification.assertCount(3);
        Notification.assertNothingSentTo(person(3));
        expect(Notification.sent(ada, Hello).map((n: Hello) => n.who)).toEqual(['Ada']);
        expect(Notification.hasSent(ada, QueuedHello)).toBe(true);
        expect(sentMail()).toHaveLength(0);
    });

    it('fails with Laravel messages', async () => {
        Notification.fake();
        Notification.assertNothingSent();
        expect(() => Notification.assertSentTo(person(), Hello)).toThrow(AssertionError);
        expect(() => Notification.assertSentTo(person(), Hello)).toThrow('The expected [Tests\\Notifications\\Hello] notification was not sent.');
        await notify(person(), new Hello());
        expect(() => Notification.assertSentToTimes(person(), Hello, 2)).toThrow('Expected [Tests\\Notifications\\Hello] to be sent 2 times, but was sent 1 times.');
        expect(() => Notification.assertNotSentTo(person(), Hello)).toThrow('The unexpected [Tests\\Notifications\\Hello] notification was sent.');
        expect(() => Notification.assertNothingSent()).toThrow('Notifications were sent unexpectedly.');
        expect(() => Notification.assertCount(2)).toThrow('Expected 2 notifications to be sent, but 1 were sent.');
    });

    it('asks to be faked before asserting', () => {
        expect(() => Notification.assertNothingSent()).toThrow('Notifications are not faked: call Notification.fake() first.');
    });
});
