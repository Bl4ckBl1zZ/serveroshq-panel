/**
 * Mail: mailables, the array/log/resend/failover/roundrobin transports, Mail.extend,
 * queued mailables, MessageSent, the plain-text brand view, MailHealth and Mail.fake.
 */
import { AssertionError } from 'node:assert';
import { describe, expect, it } from 'vitest';
import { Http } from '@/server/httpClient';
import { setConfig } from '@/server/laravel/config';
import { travelTo } from '@/server/laravel/clock';
import { Log } from '@/server/log';
import { Event, MessageSent } from '@/server/events';
import { Queue } from '@/server/queue';
import {
    ArrayTransport,
    brandText,
    BrandMail,
    Mail,
    Mailable,
    MailViews,
    SendQueuedMailable,
    TransportException,
    type MailContent,
    type MailEnvelope,
} from '@/server/mail';
import type { Email } from '@/server/mail/Email';
import { MailHealth } from '@/server/mail/MailHealth';
import { TestEmail } from '@/server/mail/TestEmail';

class Welcome extends Mailable {
    static override phpClass = 'Tests\\Mail\\Welcome';
    constructor(public who: string) {
        super();
    }
    override envelope(): MailEnvelope {
        return { subject: `Welcome, ${this.who}`, replyTo: 'help@example.com' };
    }
    override content(): MailContent {
        return { htmlString: `<p>Hi ${this.who}</p>`, text: 'mail.brand-text', with: { heading: `Hi ${this.who}`, paragraphs: ['Glad you are here.'] } };
    }
}

class QueuedWelcome extends Welcome {
    static override phpClass = 'Tests\\Mail\\QueuedWelcome';
    static override shouldQueue = true;
}

const arrayMessages = () => (Mail.mailer('array').getSymfonyTransport() as ArrayTransport).messages();

describe('sending', () => {
    it('builds the message and hands it to the default mailer', async () => {
        setConfig({ 'mail.default': 'array', 'mail.from.address': 'hello@serveros.test', 'mail.from.name': 'ServerOS' });
        await Mail.to('ada@example.com').cc({ address: 'bo@example.com', name: 'Bo' }).send(new Welcome('Ada'));
        const [sent] = arrayMessages();
        const email = sent.getOriginalMessage();
        expect(email.getSubject()).toBe('Welcome, Ada');
        expect(email.getFrom()[0].toString()).toBe('"ServerOS" <hello@serveros.test>');
        expect(email.getTo().map((a) => a.getAddress())).toEqual(['ada@example.com']);
        expect(email.getCc()[0].getName()).toBe('Bo');
        expect(email.getReplyTo()[0].getAddress()).toBe('help@example.com');
        expect(email.getHtmlBody()).toBe('<p>Hi Ada</p>');
        expect(email.getTextBody()).toBe('Hi Ada\n\nGlad you are here.\n\n');
        expect(sent.getEnvelope().getRecipients().map((a) => a.getAddress())).toEqual(['ada@example.com', 'bo@example.com']);
    });

    it('sends raw text through a named mailer', async () => {
        await Mail.mailer('array').raw('Plain hello', (m) => m.to('ada@example.com').subject('Raw'));
        const email = arrayMessages()[0].getOriginalMessage();
        expect(email.getSubject()).toBe('Raw');
        expect(email.getTextBody()).toBe('Plain hello');
    });

    it('writes to the log with the log transport', async () => {
        const spy = Log.spy();
        setConfig({ 'mail.mailers.log': { transport: 'log', channel: null } });
        await Mail.mailer('log').to('ada@example.com').send(new TestEmail());
        spy.shouldHaveReceived('debug').withArgs((m: unknown) => String(m).includes('Subject: ServerOS test email')).once();
    });

    it('fires MessageSent after a send', async () => {
        Event.fake([MessageSent]);
        await Mail.mailer('array').to('ada@example.com').send(new TestEmail());
        Event.assertDispatched(MessageSent, (e: MessageSent) => e.sent.getOriginalMessage().getSubject() === 'ServerOS test email');
    });

    it('queues ShouldQueue mailables, and the job sends them', async () => {
        Queue.fake();
        await Mail.to('ada@example.com').send(new QueuedWelcome('Ada'));
        Queue.assertPushed(SendQueuedMailable, (job: SendQueuedMailable) => job.mailable.hasTo('ada@example.com'));
        expect(arrayMessages()).toHaveLength(0);
    });

    it('sends queued mailables on the sync connection', async () => {
        setConfig({ 'queue.default': 'sync', 'mail.default': 'array' });
        await Mail.to('ada@example.com').queue(new Welcome('Ada'));
        expect(arrayMessages().map((m) => m.getOriginalMessage().getSubject())).toEqual(['Welcome, Ada']);
    });

    it('posts to the Resend API', async () => {
        Http.fake({ 'api.resend.com/*': Http.response({ id: 're_123' }) });
        setConfig({ 'mail.mailers.resend': { transport: 'resend' }, 'services.resend.key': 're_secret' });
        const sent = await Mail.mailer('resend').to('ada@example.com').send(new TestEmail());
        expect(sent).not.toBeNull();
        Http.assertSent((r) => r.url() === 'https://api.resend.com/emails' && r.hasHeader('Authorization', 'Bearer re_secret') && r.data().subject === 'ServerOS test email');
    });

    it('turns a Resend refusal into a TransportException', async () => {
        Http.fake({ 'api.resend.com/*': Http.response({ message: 'daily_quota_exceeded' }, 429) });
        setConfig({ 'mail.mailers.resend': { transport: 'resend' }, 'services.resend.key': 're_secret' });
        await expect(Mail.mailer('resend').to('ada@example.com').send(new TestEmail())).rejects.toThrow(
            new TransportException('Request to the Resend API failed. Reason: daily_quota_exceeded'),
        );
    });

    it('refuses transports whose package the app does not install', () => {
        setConfig({ 'mail.mailers.ses': { transport: 'ses' }, 'mail.mailers.postmark': { transport: 'postmark' } });
        expect(() => Mail.mailer('ses')).toThrow('The [ses] mail transport needs a package the app does not install');
        expect(() => Mail.mailer('postmark')).toThrow('The [postmark] mail transport needs a package the app does not install');
        expect(() => Mail.mailer('nope')).toThrow('Mailer [nope] is not defined.');
    });
});

describe('failover and round robin', () => {
    const refusing = () => ({
        send(_: Email): never {
            throw new TransportException('down');
        },
    });

    it('fail over to the next mailer and throw when all fail', async () => {
        const backup = new ArrayTransport();
        Mail.extend('refusing', refusing);
        Mail.extend('backup', () => backup);
        setConfig({
            'mail.mailers.a': { transport: 'refusing' },
            'mail.mailers.b': { transport: 'backup' },
            'mail.mailers.chain': { transport: 'failover', mailers: ['a', 'b'] },
            'mail.mailers.dead': { transport: 'failover', mailers: ['a', 'a'] },
        });
        await Mail.mailer('chain').to('ada@example.com').send(new TestEmail());
        expect(backup.messages()).toHaveLength(1);
        await expect(Mail.mailer('dead').to('ada@example.com').send(new TestEmail())).rejects.toThrow('All transports failed.');
    });

    it('spread messages over the mailers', async () => {
        const one = new ArrayTransport();
        const two = new ArrayTransport();
        Mail.extend('one', () => one);
        Mail.extend('two', () => two);
        setConfig({
            'mail.mailers.one': { transport: 'one' },
            'mail.mailers.two': { transport: 'two' },
            'mail.mailers.rr': { transport: 'roundrobin', mailers: ['one', 'two'] },
        });
        for (let i = 0; i < 4; i++) await Mail.mailer('rr').to('ada@example.com').send(new TestEmail());
        expect([one.messages().length, two.messages().length]).toEqual([2, 2]);
    });
});

describe('views and health', () => {
    it('renders the plain-text brand view like the Blade template', () => {
        expect(
            brandText({
                heading: 'Weekly summary',
                paragraphs: ['Here is your week.'],
                sections: [{ title: 'Machines', rows: [{ name: 'web-1', value: 'healthy' }, { name: 'db-1', value: '' }], more: 'and 3 more' }],
                after: [],
                button: { label: 'Open ServerOS', url: 'https://serveros.test' },
                note: null,
                signature: 'ServerOS',
                footer: ['You get this because you are a member.'],
                unsubscribe: { label: 'Unsubscribe', url: 'https://serveros.test/u' },
            }),
        ).toBe(
            'Weekly summary\n\nHere is your week.\n\nMachines\n- web-1: healthy\n- db-1\n- and 3 more\n\nOpen ServerOS: https://serveros.test\n\nServerOS\n\nYou get this because you are a member.\nUnsubscribe: https://serveros.test/u\n',
        );
    });

    it('renders the HTML brand frame: logo, footer, unsubscribe and the year', () => {
        travelTo('2026-12-08T10:00:00Z');
        setConfig({ 'app.name': 'ServerOS', 'app.url': 'https://panel.test', 'serveros.brand.company': 'Acme GmbH', 'serveros.brand.address': 'Berlin' });
        const html = MailViews.render('mail.brand', BrandMail.data({ image: 'verify', heading: 'Confirm <you>', paragraphs: ['Line one\nline two'], footer: ['Why you get this.'], unsubscribe: { url: 'https://u.test/x?a=1&b=2', label: 'Unsubscribe' } }));
        expect(html).toContain('<title>Confirm &lt;you&gt;</title>');
        expect(html).toContain('https://panel.test/images/email/logo-ink.png');
        expect(html).toContain('Line one<br>\nline two');
        expect(html).toContain('<a href="https://u.test/x?a=1&amp;b=2" style="color:#8A8A84; text-decoration:underline;">Unsubscribe</a>');
        expect(html).toContain('&copy; 2026 Acme GmbH · Berlin');
        const branded = MailViews.render('mail.brand', BrandMail.data({ image: 'subscribe', brand: 'Acme status', heading: 'Hi' }));
        expect(branded).not.toContain('logo-ink.png');
        expect(branded).not.toContain('&copy;');
    });

    it('hides configured secrets in transport errors', () => {
        setConfig({ 'services.resend.key': 're_live_abcdef', 'mail.mailers.brevo': { transport: 'smtp', password: 'xsmtp-secret' } });
        expect(MailHealth.redact('auth failed for re_live_abcdef and xsmtp-secret')).toBe('auth failed for [hidden] and [hidden]');
    });

    it('sends the test email, or records and returns the error', async () => {
        setConfig({ 'mail.default': 'array' });
        expect(await MailHealth.sendTest({ email: 'ada@example.com' })).toBeNull();
        expect(arrayMessages()[0].getOriginalMessage().getHtmlBody()).toContain('Sent through <strong>array</strong>');

        Mail.extend('refusing', () => ({
            send() {
                throw new TransportException('bad key re_live_abcdef');
            },
        }));
        setConfig({ 'mail.default': 'broken', 'mail.mailers.broken': { transport: 'refusing' }, 'services.resend.key': 're_live_abcdef' });
        expect(await MailHealth.sendTest({ email: 'ada@example.com' })).toBe('bad key [hidden]');
        const { failures } = await MailHealth.props();
        expect(failures.map((f) => [f.mailer, f.error])).toEqual([['broken', 'bad key [hidden]']]);
    });
});

describe('Mail.fake', () => {
    it('records sent and queued mailables', async () => {
        Mail.fake();
        await Mail.to('ada@example.com').send(new Welcome('Ada'));
        await Mail.to('bo@example.com').send(new QueuedWelcome('Bo'));
        await Mail.mailer('smtp').to('cy@example.com').queue(new Welcome('Cy'));

        Mail.assertSent(Welcome, (m: Welcome) => m.hasTo('ada@example.com') && m.hasSubject('Welcome, Ada'));
        Mail.assertSent(Welcome, 1);
        Mail.assertSentCount(1);
        Mail.assertQueued(QueuedWelcome, (m: QueuedWelcome) => m.hasTo('bo@example.com'));
        Mail.assertQueued(Welcome, (m: Welcome, mailer) => m.hasTo('cy@example.com') && mailer === 'smtp');
        Mail.assertQueuedCount(2);
        Mail.assertOutgoingCount(3);
        Mail.assertNotSent(TestEmail);
        Mail.assertNotQueued(TestEmail);
        expect(Mail.sent(Welcome).map((m: Welcome) => m.who)).toEqual(['Ada']);
        expect(Mail.hasQueued(QueuedWelcome)).toBe(true);
        expect(Mail.hasSent(TestEmail)).toBe(false);
    });

    it('fails with Laravel messages', async () => {
        Mail.fake();
        Mail.assertNothingOutgoing();
        expect(() => Mail.assertSent(Welcome)).toThrow(AssertionError);
        expect(() => Mail.assertSent(Welcome)).toThrow('The expected [Tests\\Mail\\Welcome] mailable was not sent.');
        expect(() => Mail.assertQueued(Welcome)).toThrow('The expected [Tests\\Mail\\Welcome] mailable was not queued.');
        await Mail.to('ada@example.com').send(new Welcome('Ada'));
        expect(() => Mail.assertSent(Welcome, 2)).toThrow('The expected [Tests\\Mail\\Welcome] mailable was sent 1 times instead of 2 times.');
        expect(() => Mail.assertNotSent(Welcome)).toThrow('The unexpected [Tests\\Mail\\Welcome] mailable was sent.');
        expect(() => Mail.assertNothingSent()).toThrow('The following mailables were sent unexpectedly: Tests\\Mail\\Welcome');
        expect(() => Mail.assertSentCount(2)).toThrow('The total number of mailables sent was 1 instead of 2.');
    });

    it('asks to be faked before asserting', () => {
        expect(() => Mail.assertNothingSent()).toThrow('Mail is not faked');
    });
});
