/**
 * App\Mail\StatusPageUpdate: an incident or monitor update for a status page's
 * subscribers, with one-click unsubscribe headers. Queued by StatusSubscriptions.
 */
import { route } from '@/server/http/router';
import { now } from '@/server/laravel/clock';
import { BrandMail } from './BrandMail';
import { Mailable, type MailContent, type MailEnvelope, type MailHeaders } from './Mailable';
import type { Model } from '@/server/orm/Model';
import { subscriberUrl, type StatusSubscribeConfirm } from './StatusSubscribeConfirm';

type Subscriber = StatusSubscribeConfirm['subscriber'];

export class StatusPageUpdate extends Mailable {
    static override phpClass = 'App\\Mail\\StatusPageUpdate';

    constructor(
        public subscriber: Subscriber,
        public pageTitle: string,
        public subjectLine: string,
        public heading: string,
        public state: string,
        public body: string,
    ) {
        super();
    }

    override envelope(): MailEnvelope {
        return { subject: `[${this.pageTitle}] ${this.subjectLine}` };
    }

    override async headers(): Promise<MailHeaders> {
        return {
            text: {
                'List-Unsubscribe': `<${await subscriberUrl(this.subscriber, 'status.unsubscribe')}>`,
                'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
            },
        };
    }

    /** The dot next to the state: resolved is good, identified/monitoring warn, else bad. */
    tone(): 'good' | 'warn' | 'bad' {
        const state = this.state.toLowerCase();
        if (state === 'resolved') return 'good';
        if (state === 'identified' || state === 'monitoring') return 'warn';
        return 'bad';
    }

    override async content(): Promise<MailContent> {
        const page = await this.subscriber.related<(Model & { slug: string }) | null>('subscribable');
        const unsubscribe = await subscriberUrl(this.subscriber, 'status.unsubscribe');
        return {
            view: 'mail.brand',
            text: 'mail.brand-text',
            with: BrandMail.data({
                image: 'status',
                brand: this.pageTitle,
                heading: this.heading,
                sections: [{ rows: [{ name: this.state, dot: this.tone(), value: `${now().format('H:i')} UTC`, tone: 'mono' }] }],
                after: this.body.split(/\r\n|\n|\r/).filter((line) => line.trim() !== ''),
                button: { label: 'Open the status page', url: route('status.show', page?.slug) },
                footer: [`You asked for updates from ${this.pageTitle}. Sent by ServerOS.`],
                unsubscribe: { url: unsubscribe, label: 'Unsubscribe' },
            }),
        };
    }
}
