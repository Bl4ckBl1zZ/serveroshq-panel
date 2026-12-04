/**
 * Illuminate\Notifications\Notification (+ Queueable) and AnonymousNotifiable.
 *
 *   export class EmailChanged extends Notification {
 *       static override phpClass = 'App\\Notifications\\EmailChanged';
 *       constructor(public name: string, public newEmail: string) { super(); }
 *       override via(): string[] { return ['mail']; }
 *       override toMail(): MailMessage { return new MailMessage().subject('...').line('...'); }
 *   }
 *   await Notification.route('mail', previous).notify(new EmailChanged(user.name, user.email));
 *   await notify(user, new MonitorAlert(...));             // $user->notify(...)
 *
 * `implements ShouldQueue` is `static shouldQueue = true`; `$delay` is `delaySeconds`.
 * toMail()/toArray() may be async (they often read relations).
 */
import { registerPhpClass } from '@/server/queue/serialize';
import type { DelayValue } from '@/server/queue/Job';
import type { Mailable } from '@/server/mail/Mailable';
import type { MailMessage } from './MailMessage';

export type Notifiable = object;

export abstract class Notification {
    static phpClass = '';
    /** implements ShouldQueue. */
    static shouldQueue = false;

    /** Set when sent (a uuid shared by every channel of one send). */
    id: string | null = null;
    locale: string | null = null;

    // Queueable
    connection: string | null = null;
    queue: string | null = null;
    delaySeconds: DelayValue = null;
    dispatchAfterCommit: boolean | null = null;
    tries: number | null = null;
    timeout: number | null = null;

    constructor() {
        registerPhpClass(this.constructor as typeof Notification);
    }

    /** The channels to send on ('mail', 'database'). */
    abstract via(notifiable: Notifiable): string[] | Promise<string[]>;

    toMail?(notifiable: Notifiable): MailMessage | Mailable | Promise<MailMessage | Mailable>;
    toArray?(notifiable: Notifiable): Record<string, unknown> | Promise<Record<string, unknown>>;
    toDatabase?(notifiable: Notifiable): Record<string, unknown> | Promise<Record<string, unknown>>;
    /** Return false to skip a channel (shouldSend). */
    shouldSend?(notifiable: Notifiable, channel: string): boolean | Promise<boolean>;

    onQueue(queue: string | null): this {
        this.queue = queue;
        return this;
    }
    onConnection(connection: string | null): this {
        this.connection = connection;
        return this;
    }
    delay(delay: DelayValue): this {
        this.delaySeconds = delay;
        return this;
    }
    afterCommit(): this {
        this.dispatchAfterCommit = true;
        return this;
    }
    setLocale(locale: string | null): this {
        this.locale = locale;
        return this;
    }
}

export function shouldQueueNotification(notification: Notification): boolean {
    return (notification.constructor as typeof Notification).shouldQueue === true;
}

/** Illuminate\Notifications\AnonymousNotifiable: Notification::route('mail', 'a@b.c'). */
export class AnonymousNotifiable {
    static phpClass = 'Illuminate\\Notifications\\AnonymousNotifiable';

    routes: Record<string, unknown> = {};

    route(channel: string, route: unknown): this {
        if (channel === 'database') throw new Error('The database channel does not support on-demand notifications.');
        this.routes[channel] = route;
        return this;
    }

    routeNotificationFor(channel: string): unknown {
        return this.routes[channel] ?? null;
    }

    async notify(notification: Notification): Promise<void> {
        const { Notification: Facade } = await import('./NotificationManager');
        await Facade.send(this, notification);
    }

    async notifyNow(notification: Notification, channels: string[] | null = null): Promise<void> {
        const { Notification: Facade } = await import('./NotificationManager');
        await Facade.sendNow(this, notification, channels);
    }

    getKey(): null {
        return null;
    }
}

/**
 * Notifiable::routeNotificationFor(): a `routeNotificationForMail()` method, then
 * the `email` attribute for mail (Laravel's default).
 */
export function routeNotificationFor(notifiable: Notifiable, channel: string, notification?: Notification): unknown {
    if (notifiable instanceof AnonymousNotifiable) return notifiable.routeNotificationFor(channel);
    const method = `routeNotificationFor${channel.charAt(0).toUpperCase()}${channel.slice(1)}`;
    const n = notifiable as Record<string, unknown>;
    if (typeof n[method] === 'function') return (n[method] as (x?: Notification) => unknown).call(notifiable, notification);
    if (typeof n.routeNotificationFor === 'function') return (n.routeNotificationFor as (c: string, x?: Notification) => unknown).call(notifiable, channel, notification);
    if (channel === 'mail') return n.email ?? null;
    return null;
}
