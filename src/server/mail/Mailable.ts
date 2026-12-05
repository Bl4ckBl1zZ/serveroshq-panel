/**
 * Illuminate\Mail\Mailable: an email as a class.
 *
 * PHP:
 *   class StatusSubscribeConfirm extends Mailable {
 *       public function __construct(public StatusSubscriber $subscriber, public string $pageTitle) {}
 *       public function envelope(): Envelope { return new Envelope(subject: "Confirm updates from {$this->pageTitle}"); }
 *       public function content(): Content { return new Content(view: 'mail.brand', text: 'mail.brand-text', with: [...]); }
 *   }
 *   Mail::to($email)->queue(new StatusSubscribeConfirm($subscriber, $title));
 *
 * TS:
 *   export class StatusSubscribeConfirm extends Mailable {
 *       static override phpClass = 'App\\Mail\\StatusSubscribeConfirm';
 *       constructor(public subscriber: StatusSubscriber, public pageTitle: string) { super(); }
 *       override envelope(): MailEnvelope { return { subject: `Confirm updates from ${this.pageTitle}` }; }
 *       override content(): MailContent { return { view: 'mail.brand', text: 'mail.brand-text', with: {...} }; }
 *   }
 *   await Mail.to(email).queue(new StatusSubscribeConfirm(subscriber, title));
 *
 * Property names differ where PHP has a property and a method of the same name: the
 * recipients are in `recipients.{to,cc,bcc,replyTo,from}`, the subject in `mailSubject`,
 * the mailer in `mailerName`, `$delay` in `delaySeconds`. `ShouldQueue` is
 * `static shouldQueue = true`. Views render through MailViews (views.ts).
 */
import { config } from '@/server/laravel/config';
import { withLocale } from '@/server/laravel/translator';
import { registerPhpClass } from '@/server/queue/serialize';
import type { DelayValue } from '@/server/queue/Job';
import { Address, Email, addresses, type AddressInput } from './Email';
import { MailViews } from './views';

export interface Recipient {
    address: string;
    name: string;
}

/** Illuminate\Mail\Mailables\Envelope. */
export interface MailEnvelope {
    from?: AddressInput;
    to?: AddressInput;
    cc?: AddressInput;
    bcc?: AddressInput;
    replyTo?: AddressInput;
    subject?: string | null;
    tags?: string[];
    metadata?: Record<string, string>;
}

/** Illuminate\Mail\Mailables\Content. */
export interface MailContent {
    view?: string | null;
    html?: string | null;
    text?: string | null;
    markdown?: string | null;
    htmlString?: string | null;
    with?: Record<string, unknown>;
}

/** Illuminate\Mail\Mailables\Headers. */
export interface MailHeaders {
    messageId?: string | null;
    references?: string[];
    text?: Record<string, string>;
}

export interface MailAttachment {
    filename: string;
    content: Buffer | string;
    contentType?: string;
}

type Kind = 'to' | 'cc' | 'bcc' | 'replyTo' | 'from';

const BASE_KEYS = new Set([
    'recipients',
    'mailSubject',
    'mailerName',
    'locale',
    'viewName',
    'textViewName',
    'htmlBody',
    'viewData',
    'connection',
    'queue',
    'delaySeconds',
    'dispatchAfterCommit',
    'tries',
    'timeout',
]);

export abstract class Mailable {
    static phpClass = '';
    /** implements ShouldQueue: Mail::to()->send() queues it. */
    static shouldQueue = false;

    recipients: Record<Kind, Recipient[]> = { to: [], cc: [], bcc: [], replyTo: [], from: [] };
    mailSubject: string | null = null;
    mailerName: string | null = null;
    locale: string | null = null;
    /** ->view() / ->text() / ->html() set by build()-style mailables. */
    viewName: string | null = null;
    textViewName: string | null = null;
    htmlBody: string | null = null;
    viewData: Record<string, unknown> = {};

    // Queueable
    connection: string | null = null;
    queue: string | null = null;
    delaySeconds: DelayValue = null;
    dispatchAfterCommit: boolean | null = null;
    tries: number | null = null;
    timeout: number | null = null;

    constructor() {
        registerPhpClass(this.constructor as typeof Mailable);
    }

    // ---------------------------------------------------------------- definition (override)

    envelope(): MailEnvelope {
        return {};
    }
    /** May be async (PHP reads lazy relations; here they're awaited). */
    content(): MailContent | Promise<MailContent> {
        return {};
    }
    headers(): MailHeaders | Promise<MailHeaders> {
        return {};
    }
    attachments(): MailAttachment[] | Promise<MailAttachment[]> {
        return [];
    }

    // ---------------------------------------------------------------- fluent setters

    protected setAddress(kind: Kind, address: AddressInput, name: string | null = null): this {
        for (const a of addresses(address, name)) this.recipients[kind].push({ address: a.address, name: a.name });
        return this;
    }
    to(address: AddressInput, name: string | null = null): this {
        return this.setAddress('to', address, name);
    }
    cc(address: AddressInput, name: string | null = null): this {
        return this.setAddress('cc', address, name);
    }
    bcc(address: AddressInput, name: string | null = null): this {
        return this.setAddress('bcc', address, name);
    }
    replyTo(address: AddressInput, name: string | null = null): this {
        return this.setAddress('replyTo', address, name);
    }
    from(address: AddressInput, name: string | null = null): this {
        return this.setAddress('from', address, name);
    }
    subject(subject: string): this {
        this.mailSubject = subject;
        return this;
    }
    mailer(name: string | null): this {
        this.mailerName = name;
        return this;
    }
    setLocale(locale: string | null): this {
        this.locale = locale;
        return this;
    }
    view(name: string, data: Record<string, unknown> = {}): this {
        this.viewName = name;
        this.viewData = { ...this.viewData, ...data };
        return this;
    }
    text(name: string, data: Record<string, unknown> = {}): this {
        this.textViewName = name;
        this.viewData = { ...this.viewData, ...data };
        return this;
    }
    html(html: string): this {
        this.htmlBody = html;
        return this;
    }
    with(key: string | Record<string, unknown>, value: unknown = null): this {
        if (typeof key === 'string') this.viewData[key] = value;
        else this.viewData = { ...this.viewData, ...key };
        return this;
    }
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

    // ---------------------------------------------------------------- inspection (tests)

    private envelopeList(kind: Kind): Address[] {
        const env = this.envelope();
        return addresses((env as Record<string, AddressInput>)[kind] ?? null);
    }

    /** Everyone of a kind: set on the mailable or in envelope(). */
    allRecipients(kind: Kind): Recipient[] {
        return [...this.recipients[kind], ...this.envelopeList(kind).map((a) => ({ address: a.address, name: a.name }))];
    }

    protected hasRecipient(kind: Kind, address: AddressInput, name: string | null = null): boolean {
        const wanted = addresses(address, name);
        if (wanted.length === 0) return false;
        const list = this.allRecipients(kind);
        return wanted.every((w) => list.some((r) => r.address.toLowerCase() === w.address.toLowerCase() && (name === null || !w.name || r.name === w.name)));
    }
    hasTo(address: AddressInput, name: string | null = null): boolean {
        return this.hasRecipient('to', address, name);
    }
    hasCc(address: AddressInput, name: string | null = null): boolean {
        return this.hasRecipient('cc', address, name);
    }
    hasBcc(address: AddressInput, name: string | null = null): boolean {
        return this.hasRecipient('bcc', address, name);
    }
    hasReplyTo(address: AddressInput, name: string | null = null): boolean {
        return this.hasRecipient('replyTo', address, name);
    }
    hasFrom(address: AddressInput, name: string | null = null): boolean {
        return this.hasRecipient('from', address, name);
    }
    /** The subject as sent: ->subject(), envelope()->subject, or the class name in words. */
    resolvedSubject(): string {
        if (this.mailSubject) return this.mailSubject;
        const env = this.envelope().subject;
        if (env) return env;
        const base = (this.constructor as typeof Mailable).phpClass.split('\\').pop() || this.constructor.name;
        return base.replace(/([a-z\d])([A-Z])/g, '$1 $2').replace(/\b\w/g, (c) => c.toUpperCase());
    }
    hasSubject(subject: string): boolean {
        return this.resolvedSubject() === subject;
    }

    // ---------------------------------------------------------------- rendering

    /** Public properties of the subclass + viewData + content()->with (buildViewData). */
    async buildViewData(content?: MailContent): Promise<Record<string, unknown>> {
        const data: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(this)) if (!BASE_KEYS.has(k)) data[k] = v;
        return { ...data, ...this.viewData, ...((content ?? (await this.content())).with ?? {}) };
    }

    /** Mailable::render(): the HTML (or text when there's no HTML). */
    async render(): Promise<string> {
        const { html, text } = await this.renderBodies();
        return html ?? text ?? '';
    }

    /** The HTML and text bodies, rendered in the mailable's locale. */
    async renderBodies(): Promise<{ html: string | null; text: string | null }> {
        return withLocale(this.locale, () => this.renderBodiesNow());
    }

    private async renderBodiesNow(): Promise<{ html: string | null; text: string | null }> {
        const content = await this.content();
        const data = await this.buildViewData(content);
        let html: string | null = this.htmlBody ?? content.htmlString ?? null;
        const htmlView = content.view ?? content.html ?? this.viewName;
        if (html === null && htmlView) html = MailViews.render(htmlView, data);
        const textView = content.text ?? this.textViewName;
        const text = textView ? MailViews.render(textView, data) : null;
        if (html === null && content.markdown) html = MailViews.render(content.markdown, data);
        return { html, text };
    }

    /** Build the message a transport sends (Mailable::send's buildFrom/buildRecipients/...). */
    async buildEmail(): Promise<Email> {
        // Mailable::send renders inside withLocale($this->locale).
        return withLocale(this.locale, () => this.buildEmailNow());
    }

    private async buildEmailNow(): Promise<Email> {
        const email = new Email();
        const from = this.allRecipients('from');
        const fallbackFrom = addresses({ address: config('mail.from.address') as string, name: (config('mail.from.name') as string | null) ?? '' });
        email.from(...(from.length ? from.map((r) => new Address(r.address, r.name)) : fallbackFrom));
        email.to(...this.allRecipients('to').map((r) => new Address(r.address, r.name)));
        email.cc(...this.allRecipients('cc').map((r) => new Address(r.address, r.name)));
        email.bcc(...this.allRecipients('bcc').map((r) => new Address(r.address, r.name)));
        email.replyTo(...this.allRecipients('replyTo').map((r) => new Address(r.address, r.name)));
        email.subject(this.resolvedSubject());
        const { html, text } = await this.renderBodies();
        email.html(html).text(text);
        const headers = await this.headers();
        if (headers.messageId) email.getHeaders().addTextHeader('Message-ID', `<${headers.messageId}>`);
        if (headers.references?.length) email.getHeaders().addTextHeader('References', headers.references.map((r) => `<${r}>`).join(' '));
        for (const [name, value] of Object.entries(headers.text ?? {})) email.getHeaders().addTextHeader(name, value);
        for (const a of await this.attachments()) email.attach(a.content, a.filename, a.contentType);
        return email;
    }
}

export function isMailable(value: unknown): value is Mailable {
    return value instanceof Mailable;
}

export function shouldQueueMailable(mailable: Mailable): boolean {
    return (mailable.constructor as typeof Mailable).shouldQueue === true;
}
