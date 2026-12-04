/**
 * Illuminate\Notifications\Messages\MailMessage (+ SimpleMessage): what a
 * notification's toMail() returns.
 *
 *   return new MailMessage()
 *       .subject('Your ServerOS account is ready')
 *       .greeting(`Hi ${user.name},`)
 *       .line('You’re in early.')
 *       .action('Choose your password', url)
 *       .line('The link works for 60 minutes.');
 *
 * Fluent methods keep Laravel's names (subject(), greeting(), salutation(), view(),
 * from(), replyTo(), cc(), bcc(), markdown(), theme(), priority(), mailer()). PHP
 * also has properties with those names; here they are `<name>Value`
 * ($mail->subject is `mail.subjectValue`, $mail->salutation `mail.salutationValue`,
 * $mail->view `mail.viewValue`). introLines, outroLines, actionText, actionUrl,
 * viewData and level keep their names. Rendering (toEmail): a `view` renders through MailViews;
 * `notifications::email` (the default markdown) renders as Laravel does with the app's layout
 * and `serveros` theme (./markdownMail.ts); another markdown name falls back to a plain layout.
 */
import { config } from '@/server/laravel/config';
import { Address, Email, addresses, type AddressInput } from '@/server/mail/Email';
import { MailViews, escapeHtml } from '@/server/mail/views';
import { renderMarkdownMailHtml, renderMarkdownMailText } from './markdownMail';

export type MailLine = string;
export type MailView = string | { html?: string; text?: string } | string[];

export class MailMessage {
    level: 'info' | 'success' | 'error' = 'info';
    /** $subject (the method subject() sets it). */
    subjectValue: string | null = null;
    /** $greeting */
    greetingValue: string | null = null;
    /** $salutation */
    salutationValue: string | null = null;
    introLines: MailLine[] = [];
    outroLines: MailLine[] = [];
    actionText: string | null = null;
    actionUrl: string | null = null;
    displayableActionUrl: string | null = null;

    /** $view */
    viewValue: MailView | null = null;
    viewData: Record<string, unknown> = {};
    /** $markdown */
    markdownValue: string | null = 'notifications::email';
    /** $theme */
    themeValue: string | null = null;
    /** $from: [address, name] */
    fromValue: [string, string | null] | [] = [];
    /** $replyTo */
    replyToValue: [string, string | null][] = [];
    /** $cc */
    ccValue: [string, string | null][] = [];
    /** $bcc */
    bccValue: [string, string | null][] = [];
    rawAttachments: { file: string | Buffer; options: { as?: string; mime?: string } }[] = [];
    /** $priority */
    priorityValue: number | null = null;
    /** withSymfonyMessage() callbacks: run on the built Email before sending. */
    callbacks: ((message: Email) => unknown)[] = [];
    /** $tags / $metadata */
    tagsValue: string[] = [];
    metadataValue: Record<string, string> = {};
    /** $mailer */
    mailerValue: string | null = null;

    // ---------------------------------------------------------------- SimpleMessage

    success(): this {
        this.level = 'success';
        return this;
    }
    error(): this {
        this.level = 'error';
        return this;
    }
    setLevel(level: 'info' | 'success' | 'error'): this {
        this.level = level;
        return this;
    }
    subject(subject: string): this {
        this.subjectValue = subject;
        return this;
    }
    greeting(greeting: string): this {
        this.greetingValue = greeting;
        return this;
    }
    salutation(salutation: string): this {
        this.salutationValue = salutation;
        return this;
    }

    line(line: string | string[] | null): this {
        return this.with(line);
    }
    lineIf(condition: unknown, line: string | string[] | null): this {
        return condition ? this.line(line) : this;
    }
    lines(lines: Iterable<string>): this {
        for (const l of lines) this.line(l);
        return this;
    }
    linesIf(condition: unknown, lines: Iterable<string>): this {
        return condition ? this.lines(lines) : this;
    }

    /** SimpleMessage::with(): before the action -> introLines, after -> outroLines. */
    with(line: string | string[] | null): this {
        if (line === null) return this;
        const text = Array.isArray(line) ? line.map((l) => l.trim()).join(' ') : line.trim();
        if (this.actionText === null) this.introLines.push(text);
        else this.outroLines.push(text);
        return this;
    }

    action(text: string, url: string): this {
        this.actionText = text;
        this.actionUrl = url;
        this.displayableActionUrl = url.replace(/^mailto:/, '');
        return this;
    }

    // ---------------------------------------------------------------- MailMessage

    /** ->view($view, $data): Blade view(s) for the body. */
    view(view: MailView, data: Record<string, unknown> = {}): this {
        this.viewValue = view;
        this.viewData = data;
        this.markdownValue = null;
        return this;
    }
    markdown(view: string, data: Record<string, unknown> = {}): this {
        this.markdownValue = view;
        this.viewData = data;
        this.viewValue = null;
        return this;
    }
    theme(theme: string): this {
        this.themeValue = theme;
        return this;
    }
    from(address: string, name: string | null = null): this {
        this.fromValue = [address, name];
        return this;
    }
    replyTo(address: string | string[], name: string | null = null): this {
        for (const a of Array.isArray(address) ? address : [address]) this.replyToValue.push([a, name]);
        return this;
    }
    cc(address: string | string[], name: string | null = null): this {
        for (const a of Array.isArray(address) ? address : [address]) this.ccValue.push([a, name]);
        return this;
    }
    bcc(address: string | string[], name: string | null = null): this {
        for (const a of Array.isArray(address) ? address : [address]) this.bccValue.push([a, name]);
        return this;
    }
    attach(file: string | Buffer, options: { as?: string; mime?: string } = {}): this {
        this.rawAttachments.push({ file, options });
        return this;
    }
    withSymfonyMessage(callback: (message: Email) => unknown): this {
        this.callbacks.push(callback);
        return this;
    }
    tag(value: string): this {
        this.tagsValue.push(value);
        return this;
    }
    metadata(key: string, value: string): this {
        this.metadataValue[key] = value;
        return this;
    }
    priority(level: number): this {
        this.priorityValue = level;
        return this;
    }
    mailer(mailer: string): this {
        this.mailerValue = mailer;
        return this;
    }

    /** toArray(): what Laravel's markdown layout receives. */
    toArray(): Record<string, unknown> {
        return {
            level: this.level,
            subject: this.subjectValue,
            greeting: this.greetingValue,
            salutation: this.salutationValue,
            introLines: this.introLines,
            outroLines: this.outroLines,
            actionText: this.actionText,
            actionUrl: this.actionUrl,
            displayableActionUrl: this.displayableActionUrl ?? '',
        };
    }

    data(): Record<string, unknown> {
        return { ...this.toArray(), ...this.viewData };
    }

    // ---------------------------------------------------------------- rendering

    private defaultGreeting(): string {
        return this.greetingValue ?? (this.level === 'error' ? 'Whoops!' : 'Hello!');
    }

    private defaultSalutation(): string {
        return this.salutationValue ?? `Regards,\n${String(config('app.name', 'Laravel'))}`;
    }

    /** notifications::email, as text. */
    renderDefaultText(): string {
        const parts: string[] = [this.defaultGreeting(), ...this.introLines];
        if (this.actionText !== null) parts.push(`${this.actionText}: ${this.actionUrl}`);
        parts.push(...this.outroLines, this.defaultSalutation());
        if (this.actionText !== null) {
            parts.push(`If you're having trouble clicking the "${this.actionText}" button, copy and paste the URL below into your web browser: ${this.displayableActionUrl}`);
        }
        return parts.join('\n\n') + '\n';
    }

    /** notifications::email as plain HTML (the markdown theme isn't ported). */
    renderDefaultHtml(): string {
        const md = (s: string) =>
            escapeHtml(s)
                .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
                .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '<a href="$2">$1</a>')
                .replace(/\n/g, '<br>');
        const parts = [`<h1>${md(this.defaultGreeting())}</h1>`, ...this.introLines.map((l) => `<p>${md(l)}</p>`)];
        if (this.actionText !== null) parts.push(`<p><a href="${escapeHtml(this.actionUrl)}">${escapeHtml(this.actionText)}</a></p>`);
        parts.push(...this.outroLines.map((l) => `<p>${md(l)}</p>`), `<p>${md(this.defaultSalutation())}</p>`);
        return `<!doctype html><html><body style="font-family:sans-serif;font-size:16px;line-height:26px;color:#3F3F3B">${parts.join('\n')}</body></html>`;
    }

    /** The HTML and text bodies. */
    renderBodies(): { html: string | null; text: string | null } {
        if (this.viewValue !== null) {
            const data = this.data();
            if (typeof this.viewValue === 'string') return { html: MailViews.render(this.viewValue, data), text: null };
            if (Array.isArray(this.viewValue)) {
                return { html: this.viewValue[0] ? MailViews.render(this.viewValue[0], data) : null, text: this.viewValue[1] ? MailViews.render(this.viewValue[1], data) : null };
            }
            return {
                html: this.viewValue.html ? MailViews.render(this.viewValue.html, data) : null,
                text: this.viewValue.text ? MailViews.render(this.viewValue.text, data) : null,
            };
        }
        if (this.markdownValue === 'notifications::email') return { html: renderMarkdownMailHtml(this), text: renderMarkdownMailText(this) };
        return { html: this.renderDefaultHtml(), text: this.renderDefaultText() };
    }

    /** Mailable-like render(): the HTML. */
    render(): string {
        const { html, text } = this.renderBodies();
        return html ?? text ?? '';
    }

    /** Build the Email for recipients (MailChannel::buildMessage). */
    toEmail(to: AddressInput, fallbackSubject: string): Email {
        const email = new Email();
        const from = this.fromValue.length ? addresses(this.fromValue[0] as string, this.fromValue[1] ?? null) : addresses({ address: config('mail.from.address') as string, name: (config('mail.from.name') as string | null) ?? '' });
        email.from(...from);
        email.to(...addresses(to));
        email.cc(...this.ccValue.flatMap(([a, n]) => addresses(a, n)));
        email.bcc(...this.bccValue.flatMap(([a, n]) => addresses(a, n)));
        email.replyTo(...this.replyToValue.flatMap(([a, n]) => addresses(a, n)));
        email.subject(this.subjectValue ?? fallbackSubject);
        const { html, text } = this.renderBodies();
        email.html(html).text(text);
        if (this.priorityValue !== null) email.getHeaders().addTextHeader('X-Priority', String(this.priorityValue));
        for (const a of this.rawAttachments) {
            if (typeof a.file !== 'string') email.attach(a.file, a.options.as ?? 'attachment', a.options.mime);
        }
        for (const cb of this.callbacks) cb(email);
        return email;
    }
}

export { Address };
