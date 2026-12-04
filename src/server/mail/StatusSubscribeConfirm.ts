/**
 * App\Mail\StatusSubscribeConfirm: double opt-in for a status page's email updates.
 * Queued by StatusSubscriptions: `Mail.to(email).queue(new StatusSubscribeConfirm(subscriber, title))`.
 *
 * Renders mail.brand / mail.brand-text with BrandMail data. StatusSubscriber::confirmUrl()
 * (route status.subscribe.confirm with the page slug and token) is computed here until
 * the model port has it.
 */
import { route } from '@/server/http/router';
import type { Model } from '@/server/orm/Model';
import { BrandMail } from './BrandMail';
import { Mailable, type MailContent, type MailEnvelope } from './Mailable';

type Subscriber = Model & { token: string };

/** StatusSubscriber::confirmUrl() / unsubscribeUrl(). */
export async function subscriberUrl(subscriber: Subscriber, name: 'status.subscribe.confirm' | 'status.unsubscribe'): Promise<string> {
    const page = await subscriber.related<(Model & { slug: string }) | null>('subscribable');
    return route(name, { slug: page?.slug, token: subscriber.token });
}

export class StatusSubscribeConfirm extends Mailable {
    static override phpClass = 'App\\Mail\\StatusSubscribeConfirm';

    constructor(
        public subscriber: Subscriber,
        public pageTitle: string,
    ) {
        super();
    }

    override envelope(): MailEnvelope {
        return { subject: `Confirm updates from ${this.pageTitle}` };
    }

    override async content(): Promise<MailContent> {
        return {
            view: 'mail.brand',
            text: 'mail.brand-text',
            with: BrandMail.data({
                image: 'subscribe',
                brand: this.pageTitle,
                heading: 'Confirm updates',
                paragraphs: [`Someone, hopefully you, asked for email updates from ${this.pageTitle}. Confirm and we’ll email you when something goes wrong and when it’s fixed.`],
                button: { label: 'Confirm updates', url: await subscriberUrl(this.subscriber, 'status.subscribe.confirm') },
                note: 'If it wasn’t you, ignore this email and nothing else will arrive.',
                footer: [`Sent by ServerOS for ${this.pageTitle}.`],
            }),
        };
    }
}
