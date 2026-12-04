/**
 * App\Support\Mail\BrandMail: the branded email layout's data, and putting it on a
 * notification's MailMessage.
 *
 *   return BrandMail.apply(new MailMessage().subject('...').line('...'), {
 *       image: 'verify', heading: 'Confirm your email', paragraphs: ['...'],
 *       button: { label: 'Confirm email', url },
 *   });
 *
 * The views are `mail.brand` (brandViews.ts) and `mail.brand-text` (views.ts).
 */
import { url } from '@/server/http/router';
import type { MailMessage } from '@/server/notifications/MailMessage';

export type BrandRow = { name: string; value?: string | null; dot?: 'good' | 'warn' | 'bad' | 'neutral' | null; muted?: boolean; tone?: 'good' | 'warn' | 'bad' | 'mono' | null };
export type BrandSection = { title?: string | null; rows: BrandRow[]; more?: string | null };
export type BrandLink = { label: string; url: string };

export interface BrandContent {
    image: string;
    heading: string;
    brand?: string | null;
    paragraphs?: string[];
    sections?: BrandSection[];
    after?: string[];
    button?: BrandLink | null;
    link?: BrandLink | null;
    note?: string | null;
    signature?: string | null;
    footer?: string[];
    align?: 'center' | 'left';
    unsubscribe?: { url: string; label: string };
}

/** asset(): a URL under public/. */
export function asset(path: string): string {
    return url(path);
}

export const BrandMail = {
    apply(mail: MailMessage, content: BrandContent): MailMessage {
        const keep = 'unsubscribe' in mail.viewData ? { unsubscribe: mail.viewData.unsubscribe } : {};
        return mail.view({ html: 'mail.brand', text: 'mail.brand-text' }, { ...BrandMail.data(content), ...keep });
    },

    data(content: BrandContent): Record<string, unknown> {
        const data: Record<string, unknown> = {
            brand: null,
            paragraphs: [],
            sections: [],
            after: [],
            button: null,
            link: null,
            note: null,
            signature: null,
            footer: [],
            align: 'center',
            ...Object.fromEntries(Object.entries(content).filter(([, v]) => v !== undefined)),
        };
        data.imageUrl = asset(`images/email/${content.image}.jpg`);
        data.iconUrl = asset(`images/email/icon-${content.image}.png`);
        data.logoUrl = asset('images/email/logo.png');
        return data;
    },
};
