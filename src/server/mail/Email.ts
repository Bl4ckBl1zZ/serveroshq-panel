/**
 * The outgoing message and the envelope a transport sees (Symfony Mime's Email/Address,
 * Mailer's SentMessage/Envelope), with the methods the app and tests call.
 *
 *   const email = new Email().from(new Address('hello@serveros.com', 'ServerOS')).to(new Address('ada@example.com'))
 *       .subject('Hi').text('Hello').html('<p>Hello</p>');
 *   email.getHeaders().addTextHeader('List-Unsubscribe', '<https://...>');
 *   sent.getEnvelope().getRecipients()[0].getAddress();   // 'ada@example.com'
 */

export class Address {
    readonly address: string;
    readonly name: string;

    constructor(address: string, name: string | null = '') {
        this.address = address.trim();
        this.name = name ?? '';
    }

    getAddress(): string {
        return this.address;
    }
    getName(): string {
        return this.name;
    }
    /** RFC 5322 form: "Name" <address>. */
    toString(): string {
        if (!this.name) return this.address;
        return `"${this.name.replace(/(["\\])/g, '\\$1')}" <${this.address}>`;
    }
}

export type AddressInput =
    | string
    | Address
    | { address?: string; email?: string; name?: string | null }
    | null
    | undefined
    | readonly AddressInput[];

/** Normalise what to()/cc()/from() accept (strings, Address, {email, name} like users, arrays of them). */
export function addresses(input: AddressInput, name: string | null = null): Address[] {
    if (input === null || input === undefined) return [];
    if (Array.isArray(input)) return (input as AddressInput[]).flatMap((i) => addresses(i));
    if (input instanceof Address) return [input];
    if (typeof input === 'string') return [new Address(input, name)];
    const obj = input as { address?: unknown; email?: unknown; name?: unknown };
    const address = typeof obj.address === 'string' ? obj.address : typeof obj.email === 'string' ? obj.email : null;
    if (!address) return [];
    return [new Address(address, name ?? (typeof obj.name === 'string' ? obj.name : ''))];
}

export class Headers {
    private readonly list: { name: string; value: string }[] = [];

    addTextHeader(name: string, value: string): this {
        this.list.push({ name, value });
        return this;
    }
    has(name: string): boolean {
        return this.list.some((h) => h.name.toLowerCase() === name.toLowerCase());
    }
    get(name: string): string | null {
        return this.list.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value ?? null;
    }
    remove(name: string): void {
        for (let i = this.list.length - 1; i >= 0; i--) if (this.list[i].name.toLowerCase() === name.toLowerCase()) this.list.splice(i, 1);
    }
    all(): { name: string; value: string }[] {
        return [...this.list];
    }
    toRecord(): Record<string, string> {
        return Object.fromEntries(this.list.map((h) => [h.name, h.value]));
    }
}

export interface Attachment {
    filename: string;
    content: Buffer | string;
    contentType?: string;
}

export class Email {
    private fromList: Address[] = [];
    private toList: Address[] = [];
    private ccList: Address[] = [];
    private bccList: Address[] = [];
    private replyToList: Address[] = [];
    private subjectValue = '';
    private textBody: string | null = null;
    private htmlBody: string | null = null;
    private readonly headers = new Headers();
    readonly attachments: Attachment[] = [];

    from(...a: Address[]): this {
        this.fromList = a;
        return this;
    }
    to(...a: Address[]): this {
        this.toList = a;
        return this;
    }
    addTo(...a: Address[]): this {
        this.toList.push(...a);
        return this;
    }
    cc(...a: Address[]): this {
        this.ccList = a;
        return this;
    }
    bcc(...a: Address[]): this {
        this.bccList = a;
        return this;
    }
    replyTo(...a: Address[]): this {
        this.replyToList = a;
        return this;
    }
    subject(s: string): this {
        this.subjectValue = s;
        return this;
    }
    text(body: string | null): this {
        this.textBody = body;
        return this;
    }
    html(body: string | null): this {
        this.htmlBody = body;
        return this;
    }
    attach(content: Buffer | string, filename: string, contentType?: string): this {
        this.attachments.push({ content, filename, contentType });
        return this;
    }

    getFrom(): Address[] {
        return this.fromList;
    }
    getTo(): Address[] {
        return this.toList;
    }
    getCc(): Address[] {
        return this.ccList;
    }
    getBcc(): Address[] {
        return this.bccList;
    }
    getReplyTo(): Address[] {
        return this.replyToList;
    }
    getSubject(): string {
        return this.subjectValue;
    }
    getTextBody(): string | null {
        return this.textBody;
    }
    getHtmlBody(): string | null {
        return this.htmlBody;
    }
    getHeaders(): Headers {
        return this.headers;
    }

    /** A readable dump (the log transport writes this). */
    toString(): string {
        const line = (name: string, list: Address[]) => (list.length ? `${name}: ${list.map((a) => a.toString()).join(', ')}\n` : '');
        let out = line('From', this.fromList) + line('To', this.toList) + line('Cc', this.ccList) + line('Bcc', this.bccList) + line('Reply-To', this.replyToList);
        out += `Subject: ${this.subjectValue}\n`;
        for (const h of this.headers.all()) out += `${h.name}: ${h.value}\n`;
        out += '\n';
        if (this.textBody !== null) out += `${this.textBody}\n`;
        if (this.htmlBody !== null) out += `\n${this.htmlBody}\n`;
        for (const a of this.attachments) out += `\n[attachment: ${a.filename}]\n`;
        return out;
    }
}

export class Envelope {
    constructor(
        private readonly sender: Address,
        private readonly recipients: Address[],
    ) {}
    getSender(): Address {
        return this.sender;
    }
    getRecipients(): Address[] {
        return this.recipients;
    }

    static create(message: Email): Envelope {
        const sender = message.getFrom()[0] ?? new Address('');
        return new Envelope(sender, [...message.getTo(), ...message.getCc(), ...message.getBcc()]);
    }
}

/** Symfony's SentMessage: what a transport returns and the MessageSent event carries. */
export class SentMessage {
    constructor(
        private readonly original: Email,
        private readonly envelope: Envelope = Envelope.create(original),
        private messageId = '',
    ) {}
    getOriginalMessage(): Email {
        return this.original;
    }
    getMessage(): Email {
        return this.original;
    }
    getEnvelope(): Envelope {
        return this.envelope;
    }
    getMessageId(): string {
        return this.messageId;
    }
    setMessageId(id: string): void {
        this.messageId = id;
    }
    toString(): string {
        return this.original.toString();
    }
}
