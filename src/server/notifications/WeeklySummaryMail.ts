/**
 * App\Notifications\WeeklySummaryMail: Monday's summary of the week (summaries:send).
 */
import { now } from '@/server/laravel/clock';
import { BrandMail, type BrandRow } from '@/server/mail/BrandMail';
import { Unsubscribes } from '@/server/mail/Unsubscribes';
import { MailMessage } from './MailMessage';
import { Notification, type Notifiable } from './Notification';

export interface WeeklySummary {
    headline: string;
    sections: { title: string; lines: string[] }[];
}

export class WeeklySummaryMail extends Notification {
    static override phpClass = 'App\\Notifications\\WeeklySummaryMail';

    constructor(
        public workspaceName: string,
        public summary: WeeklySummary,
        public url: string,
        public workspaceId: number | null = null,
    ) {
        super();
    }

    override via(): string[] {
        return ['mail'];
    }

    override toMail(notifiable: Notifiable): MailMessage {
        let mail = new MailMessage().subject(`${this.workspaceName} this week: ${this.summary.headline}`).greeting(this.summary.headline);
        for (const section of this.summary.sections) {
            mail.line(`**${section.title}**`);
            for (const line of section.lines) mail.line(`- ${line}`);
        }
        mail.action(`Open ${this.workspaceName}`, this.url).salutation('You get this on Mondays. Turn it off under Settings › Profile.');

        mail = BrandMail.apply(mail, {
            image: 'weekly',
            heading: this.summary.headline,
            paragraphs: [`${this.workspaceName}, ${WeeklySummaryMail.week()}. Here’s how the week went.`],
            sections: this.summary.sections.map((section) => ({ title: section.title, rows: section.lines.map((line) => WeeklySummaryMail.row(section.title, line)) })),
            button: { label: `Open ${this.workspaceName}`, url: this.url },
            note: 'You get this on Mondays. Turn it off under Settings › Profile.',
        });

        const email = (notifiable as { email?: unknown }).email ?? null;
        return this.workspaceId !== null && typeof email === 'string'
            ? Unsubscribes.attach(mail, Unsubscribes.url(email, 'summary', this.workspaceId), 'Stop the weekly summary')
            : mail;
    }

    static week(): string {
        const from = now().subDays(7);
        const to = now().subDay();
        return `${from.format('n') === to.format('n') ? from.format('j') : from.format('j F')} to ${to.format('j F')}`;
    }

    static row(section: string, line: string): BrandRow {
        const at = line.lastIndexOf(': ');
        if (section === 'Uptime' && at !== -1) {
            const figure = line.slice(at + 2);
            const state = figure.includes('down') ? 'warn' : figure.includes('no checks') ? 'neutral' : 'good';
            return { name: line.slice(0, at), value: figure, dot: state, tone: state === 'neutral' ? 'mono' : state };
        }
        let dot: 'good' | 'warn' | 'neutral';
        if (section === 'Needs attention') dot = line === 'Nothing right now.' ? 'good' : 'warn';
        else if (line === 'No backups ran.' || line.includes('failed')) dot = 'warn';
        else dot = 'neutral';
        return { name: line, dot };
    }
}
