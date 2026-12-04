/**
 * App\Notifications\MonitorAlert: the alert email (monitors, machines, deploys,
 * backups, workflows), with a per-workspace unsubscribe link when sent to a person.
 */
import { BrandMail } from '@/server/mail/BrandMail';
import { Unsubscribes } from '@/server/mail/Unsubscribes';
import { MailMessage } from './MailMessage';
import { Notification, type Notifiable } from './Notification';

const filled = (v: unknown) => v !== null && v !== undefined && !(typeof v === 'string' && v.trim() === '');

export class MonitorAlert extends Notification {
    static override phpClass = 'App\\Notifications\\MonitorAlert';

    constructor(
        public subject: string,
        public lines: string[],
        public url: string,
        public bad: boolean,
        public actionLabel = 'Open the monitor',
        public workspaceId: number | null = null,
    ) {
        super();
    }

    override via(): string[] {
        return ['mail'];
    }

    override toMail(notifiable: Notifiable): MailMessage {
        let mail = new MailMessage().subject(this.subject).greeting(this.subject);
        if (this.bad) mail.error();
        for (const line of this.lines) mail.line(line);
        mail.action(this.actionLabel, this.url);
        mail = BrandMail.apply(mail, {
            image: this.bad ? 'down' : 'up',
            heading: this.subject,
            paragraphs: this.lines.filter((line) => filled(line)),
            button: { label: this.actionLabel, url: this.url },
        });
        const email = (notifiable as { email?: unknown }).email ?? null;
        return this.workspaceId !== null && typeof email === 'string'
            ? Unsubscribes.attach(mail, Unsubscribes.url(email, 'alerts', this.workspaceId), 'Stop alert emails from this workspace')
            : mail;
    }
}
