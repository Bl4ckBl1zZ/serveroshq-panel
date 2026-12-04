/**
 * The Notification facade (Illuminate\Notifications\ChannelManager + NotificationSender)
 * and its fake (Illuminate\Support\Testing\Fakes\NotificationFake).
 *
 *   await Notification.send(recipients, new MonitorAlert(...));     // Notification::send
 *   await Notification.route('mail', 'sam@example.com').notify(new EmailChanged(...));
 *   await notify(user, new SshAccessNotice(access, 'approved'));      // $user->notify(...)
 *
 *   // tests
 *   Notification.fake();
 *   Notification.assertSentTo(user, MonitorAlert, (n, channels, notifiable) => n.bad);
 *   Notification.assertSentOnDemand(EmailChanged, (n, channels, notifiable) => notifiable.routes.mail === 'sam@example.com');
 *   Notification.assertSentTimes(MonitorAlert, 1);
 *   Notification.sent(user, MonitorAlert).map((n) => n.subject);
 *
 * Channels: `mail` (toMail() -> the mailer; a Mailable is sent as is) and `database`
 * (NOT PORTED: the app has no `notifications` table; using it throws). ShouldQueue
 * notifications are queued as one SendQueuedNotifications job per notifiable and channel.
 * Notifiables match in the fake by class + key (models) like Laravel; on-demand ones are
 * AnonymousNotifiable.
 */
import crypto from 'node:crypto';
import { AssertionError } from 'node:assert';
import { app, facade } from '@/server/laravel/container';
import { Model } from '@/server/orm/Model';
import { Job } from '@/server/queue/Job';
import { Bus } from '@/server/queue/Bus';
import { Mailable } from '@/server/mail/Mailable';
import { Mail } from '@/server/mail/MailManager';
import { MailMessage } from './MailMessage';
import { AnonymousNotifiable, Notification as BaseNotification, routeNotificationFor, shouldQueueNotification, type Notifiable } from './Notification';

export interface Channel {
    send(notifiable: Notifiable, notification: BaseNotification): Promise<unknown>;
}

function classBasename(n: object): string {
    const cls = n.constructor as { phpClass?: string; name: string };
    return (cls.phpClass || cls.name).split('\\').pop() ?? cls.name;
}

/** Illuminate\Notifications\Channels\MailChannel. */
export class MailChannel implements Channel {
    async send(notifiable: Notifiable, notification: BaseNotification): Promise<unknown> {
        if (typeof notification.toMail !== 'function') throw new Error(`${classBasename(notification)} has no toMail() method.`);
        const message = await notification.toMail(notifiable);
        const route = routeNotificationFor(notifiable, 'mail', notification);
        if (!route && !(message instanceof Mailable)) return null;
        if (message instanceof Mailable) return Mail.realManager().mailer(message.mailerName).send(message);
        const subject = classBasename(notification).replace(/([a-z\d])([A-Z])/g, '$1 $2').replace(/\b\w/g, (c) => c.toUpperCase());
        const to = typeof route === 'object' && route !== null && !Array.isArray(route) ? Object.entries(route as Record<string, string>).map(([address, name]) => ({ address, name })) : (route as string | string[]);
        const email = (message as MailMessage).toEmail(to, subject);
        return Mail.realManager()
            .mailer((message as MailMessage).mailerValue)
            .sendEmail(email, { __laravel_notification_id: notification.id, __laravel_notification: (notification.constructor as typeof BaseNotification).phpClass });
    }
}

/** Illuminate\Notifications\Channels\DatabaseChannel: NOT PORTED (no `notifications` table). */
export class DatabaseChannel implements Channel {
    async send(_notifiable: Notifiable, notification: BaseNotification): Promise<unknown> {
        throw new Error(`The database notification channel is not ported (the app has no notifications table); ${classBasename(notification)} asked for it.`);
    }
}

/** Illuminate\Notifications\SendQueuedNotifications. */
export class SendQueuedNotifications extends Job {
    static override phpClass = 'Illuminate\\Notifications\\SendQueuedNotifications';

    constructor(
        public notifiables: Notifiable[],
        public notification: BaseNotification,
        public channels: string[] | null = null,
    ) {
        super();
        this.tries = notification.tries ?? null;
        this.timeout = notification.timeout ?? null;
    }

    override async handle(): Promise<void> {
        await Notification.realManager().sendNow(this.notifiables, this.notification, this.channels);
    }

    displayName(): string {
        return (this.notification.constructor as typeof BaseNotification).phpClass;
    }
}

type Notifiables = Notifiable | Notifiable[];

function list(notifiables: Notifiables): Notifiable[] {
    return Array.isArray(notifiables) ? notifiables : [notifiables];
}

function cloneNotification<T extends BaseNotification>(n: T): T {
    return Object.assign(Object.create(Object.getPrototypeOf(n)) as T, n);
}

export class ChannelManager {
    protected customChannels = new Map<string, () => Channel>();
    protected resolved = new Map<string, Channel>();

    channel(name = 'mail'): Channel {
        let channel = this.resolved.get(name);
        if (channel) return channel;
        const custom = this.customChannels.get(name);
        if (custom) channel = custom();
        else if (name === 'mail') channel = new MailChannel();
        else if (name === 'database') channel = new DatabaseChannel();
        else throw new Error(`Driver [${name}] not supported.`);
        this.resolved.set(name, channel);
        return channel;
    }

    /** Notification::extend($channel, $factory). */
    extend(name: string, factory: () => Channel): this {
        this.customChannels.set(name, factory);
        this.resolved.delete(name);
        return this;
    }

    /** Notification::route($channel, $route): an on-demand notifiable. */
    route(channel: string, route: unknown): AnonymousNotifiable {
        return new AnonymousNotifiable().route(channel, route);
    }

    /** Send (queue it when ShouldQueue). */
    async send(notifiables: Notifiables, notification: BaseNotification): Promise<void> {
        if (shouldQueueNotification(notification)) {
            await this.queueNotification(notifiables, notification);
            return;
        }
        await this.sendNow(notifiables, notification);
    }

    /** Send now on each channel (NotificationSender::sendNow). */
    async sendNow(notifiables: Notifiables, notification: BaseNotification, channels: string[] | null = null): Promise<void> {
        const { Event, NotificationSending, NotificationSent } = await import('@/server/events');
        const original = notification;
        for (const notifiable of list(notifiables)) {
            const via = channels ?? (await original.via(notifiable));
            if (via.length === 0) continue;
            const id = crypto.randomUUID();
            for (const channel of via) {
                const n = cloneNotification(original);
                n.id ??= id;
                if (typeof n.shouldSend === 'function' && (await n.shouldSend(notifiable, channel)) === false) continue;
                const responses = (await Event.dispatch(new NotificationSending(notifiable, n, channel))) as unknown[];
                if (Array.isArray(responses) && responses.includes(false)) continue;
                const response = await this.channel(channel).send(notifiable, n);
                await Event.dispatch(new NotificationSent(notifiable, n, channel, response));
            }
        }
    }

    protected async queueNotification(notifiables: Notifiables, original: BaseNotification): Promise<void> {
        const id = crypto.randomUUID();
        for (const notifiable of list(notifiables)) {
            for (const channel of await original.via(notifiable)) {
                const n = cloneNotification(original);
                n.id ??= id;
                const job = new SendQueuedNotifications([notifiable], n, [channel]).onConnection(n.connection).onQueue(n.queue);
                if (n.delaySeconds !== null && n.delaySeconds !== undefined) job.delay(n.delaySeconds);
                if (n.dispatchAfterCommit !== null) job.dispatchAfterCommit = n.dispatchAfterCommit;
                await Bus.dispatch(job);
            }
        }
    }

    realManager(): ChannelManager {
        return this;
    }

    /** Notification::fake(). */
    fake(): NotificationFake {
        const fake = new NotificationFake(this.realManager());
        app.instance('notifications', fake);
        return fake;
    }

    private notFaked(): never {
        throw new Error('Notifications are not faked: call Notification.fake() first.');
    }
    assertSentTo(_notifiable: Notifiables, _n: NotificationRef, _cb?: SentCallback | number | null): void { this.notFaked(); }
    assertSentToTimes(_notifiable: Notifiable, _n: NotificationRef, _times?: number): void { this.notFaked(); }
    assertNotSentTo(_notifiable: Notifiables, _n: NotificationRef, _cb?: SentCallback | null): void { this.notFaked(); }
    assertSentOnDemand(_n: NotificationRef, _cb?: SentCallback | null): void { this.notFaked(); }
    assertSentOnDemandTimes(_n: NotificationRef, _times?: number): void { this.notFaked(); }
    assertNothingSent(): void { this.notFaked(); }
    assertNothingSentTo(_notifiable: Notifiables): void { this.notFaked(); }
    assertSentTimes(_n: NotificationRef, _times: number): void { this.notFaked(); }
    assertCount(_count: number): void { this.notFaked(); }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    sent<T extends BaseNotification = any>(_notifiable: Notifiable, _n: NotificationRef<T>, _cb?: SentCallback<T> | null): T[] { return this.notFaked(); }
    hasSent(_notifiable: Notifiable, _n: NotificationRef): boolean { return this.notFaked(); }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type NotificationRef<T extends BaseNotification = any> = string | (abstract new (...args: any[]) => T);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type SentCallback<T extends BaseNotification = any> = (notification: T, channels: string[], notifiable: any, locale: string | null) => unknown;

interface SentRecord {
    notifiable: Notifiable;
    notification: BaseNotification;
    channels: string[];
    locale: string | null;
}

function refName(ref: NotificationRef): string {
    return typeof ref === 'string' ? ref : (ref as unknown as { phpClass?: string }).phpClass || ref.name;
}

function refMatches(n: BaseNotification, ref: NotificationRef): boolean {
    const phpClass = (n.constructor as typeof BaseNotification).phpClass;
    if (typeof ref === 'string') return phpClass === ref || n.constructor.name === ref;
    return n.constructor === ref || (phpClass !== '' && phpClass === (ref as unknown as typeof BaseNotification).phpClass);
}

/** Laravel keys notifiables by class + key: two copies of one user are the same notifiable. */
function notifiableKey(n: Notifiable): unknown {
    if (n instanceof AnonymousNotifiable) return 'Illuminate\\Notifications\\AnonymousNotifiable';
    // Laravel keys by get_class($notifiable) and getKey(): any notifiable with a key matches by value.
    const getKey = (n as { getKey?: () => unknown }).getKey;
    if (n instanceof Model || typeof getKey === 'function') {
        const key = (getKey as () => unknown).call(n);
        if (key === null || key === undefined) return n;
        const cls = n.constructor as unknown as { phpClass?: string; name: string };
        return `${cls.phpClass || (n as { phpClass?: string }).phpClass || cls.name}#${String(key)}`;
    }
    return n;
}

export class NotificationFake extends ChannelManager {
    protected records: SentRecord[] = [];

    constructor(protected readonly manager: ChannelManager) {
        super();
    }

    override realManager(): ChannelManager {
        return this.manager;
    }

    override async send(notifiables: Notifiables, notification: BaseNotification): Promise<void> {
        await this.sendNow(notifiables, notification);
    }

    override async sendNow(notifiables: Notifiables, notification: BaseNotification, channels: string[] | null = null): Promise<void> {
        for (const notifiable of list(notifiables)) {
            notification.id ??= crypto.randomUUID();
            let via = channels ?? (await notification.via(notifiable));
            if (typeof notification.shouldSend === 'function') {
                const keep: string[] = [];
                for (const c of via) if ((await notification.shouldSend(notifiable, c)) !== false) keep.push(c);
                via = keep;
            }
            if (via.length === 0) continue;
            this.records.push({ notifiable, notification, channels: via, locale: notification.locale });
        }
    }

    private fail(message: string): never {
        throw new AssertionError({ message });
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    override sent<T extends BaseNotification = any>(notifiable: Notifiable, n: NotificationRef<T>, cb: SentCallback<T> | null = null): T[] {
        const key = notifiableKey(notifiable);
        return this.records
            .filter((r) => notifiableKey(r.notifiable) === key && refMatches(r.notification, n))
            .filter((r) => (cb ? cb(r.notification as T, r.channels, r.notifiable, r.locale) : true))
            .map((r) => r.notification as T);
    }

    override hasSent(notifiable: Notifiable, n: NotificationRef): boolean {
        return this.sent(notifiable, n).length > 0;
    }

    override assertSentTo(notifiable: Notifiables, n: NotificationRef, cb: SentCallback | number | null = null): void {
        if (Array.isArray(notifiable)) {
            if (notifiable.length === 0) this.fail('No notifiables given.');
            for (const one of notifiable) this.assertSentTo(one, n, cb);
            return;
        }
        if (typeof cb === 'number') return this.assertSentToTimes(notifiable, n, cb);
        if (this.sent(notifiable, n, cb).length === 0) this.fail(`The expected [${refName(n)}] notification was not sent.`);
    }

    override assertSentToTimes(notifiable: Notifiable, n: NotificationRef, times = 1): void {
        const count = this.sent(notifiable, n).length;
        if (count !== times) this.fail(`Expected [${refName(n)}] to be sent ${times} times, but was sent ${count} times.`);
    }

    override assertNotSentTo(notifiable: Notifiables, n: NotificationRef, cb: SentCallback | null = null): void {
        if (Array.isArray(notifiable)) {
            for (const one of notifiable) this.assertNotSentTo(one, n, cb);
            return;
        }
        if (this.sent(notifiable, n, cb).length > 0) this.fail(`The unexpected [${refName(n)}] notification was sent.`);
    }

    override assertSentOnDemand(n: NotificationRef, cb: SentCallback | null = null): void {
        this.assertSentTo(new AnonymousNotifiable(), n, cb);
    }

    override assertSentOnDemandTimes(n: NotificationRef, times = 1): void {
        this.assertSentToTimes(new AnonymousNotifiable(), n, times);
    }

    override assertNothingSent(): void {
        if (this.records.length > 0) this.fail(`Notifications were sent unexpectedly.`);
    }

    override assertNothingSentTo(notifiable: Notifiables): void {
        for (const one of list(notifiable)) {
            const key = notifiableKey(one);
            if (this.records.some((r) => notifiableKey(r.notifiable) === key)) this.fail('Notifications were sent unexpectedly.');
        }
    }

    override assertSentTimes(n: NotificationRef, times: number): void {
        const count = this.records.filter((r) => refMatches(r.notification, n)).length;
        if (count !== times) this.fail(`Expected [${refName(n)}] to be sent ${times} times, but was sent ${count} times.`);
    }

    override assertCount(count: number): void {
        if (this.records.length !== count) this.fail(`Expected ${count} notifications to be sent, but ${this.records.length} were sent.`);
    }

    /** Every recorded send. */
    sentNotifications(): SentRecord[] {
        return [...this.records];
    }
}

export const Notification = facade<ChannelManager>('notifications', () => new ChannelManager());

/** $notifiable->notify($notification) (Notifiable trait), usable on any model or object with an email. */
export async function notify(notifiable: Notifiable, notification: BaseNotification): Promise<void> {
    await Notification.send(notifiable, notification);
}

/** $notifiable->notifyNow($notification, $channels). */
export async function notifyNow(notifiable: Notifiable, notification: BaseNotification, channels: string[] | null = null): Promise<void> {
    await Notification.sendNow(notifiable, notification, channels);
}
