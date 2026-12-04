/**
 * Mail transports (Symfony Mailer transports as Laravel configures them in config/mail.php).
 *
 *   log         writes the message to the log channel (mail.mailers.log.channel)
 *   array       keeps messages in memory: `transport.messages()` (MAIL_MAILER=array in tests)
 *   smtp        nodemailer SMTP (host, port, scheme, username, password, timeout, local_domain, url)
 *   resend      the Resend HTTP API with services.resend.key, through the Http client (Http.fake works)
 *   sendmail    Symfony's SendmailTransport: `path` with -bs speaks SMTP over the command's stdin and
 *               stdout; with -t the message is piped in (recipients and -f added as Symfony does)
 *   failover    tries each listed mailer in order; a failing one is skipped for retry_after seconds
 *   roundrobin  spreads messages over the listed mailers, falling over to the next on failure
 *
 * ses, postmark and mailgun throw, as they do in the Laravel app: their Symfony bridges and the
 * AWS SDK are not installed there (composer.lock lists them only as suggestions).
 * Custom transports: Mail.extend('name', (config) => transport) with an object that has
 * `send(email): Promise<SentMessage | void>` (tests use ArrayTransport or throwing ones).
 */
import { spawn } from 'node:child_process';
import nodemailer, { type SendMailOptions, type Transporter } from 'nodemailer';
import { Http } from '@/server/httpClient';
import { config } from '@/server/laravel/config';
import { nowMs } from '@/server/laravel/clock';
import { Log } from '@/server/log';
import { Email, Envelope, SentMessage } from './Email';

export interface Transport {
    send(message: Email, envelope?: Envelope): Promise<SentMessage | void> | SentMessage | void;
    toString?(): string;
}

/** Symfony\Component\Mailer\Exception\TransportException. */
export class TransportException extends Error {
    constructor(message: string, options?: { cause?: unknown }) {
        super(message, options);
        this.name = 'TransportException';
    }
}

export class ArrayTransport implements Transport {
    private list: SentMessage[] = [];

    send(message: Email, envelope?: Envelope): SentMessage {
        const sent = new SentMessage(message, envelope ?? Envelope.create(message));
        this.list.push(sent);
        return sent;
    }
    /** Every message sent so far. */
    messages(): SentMessage[] {
        return [...this.list];
    }
    flush(): void {
        this.list = [];
    }
    toString(): string {
        return 'array';
    }
}

export class LogTransport implements Transport {
    constructor(private readonly channel: string | null = null) {}

    async send(message: Email, envelope?: Envelope): Promise<SentMessage> {
        Log.channel(this.channel).debug(message.toString());
        return new SentMessage(message, envelope ?? Envelope.create(message));
    }
    toString(): string {
        return 'log';
    }
}

export interface SmtpConfig {
    scheme?: string | null;
    url?: string | null;
    host?: string | null;
    port?: number | string | null;
    username?: string | null;
    password?: string | null;
    timeout?: number | null;
    local_domain?: string | null;
}

export class SmtpTransport implements Transport {
    private transporter: Transporter | null = null;

    constructor(private readonly cfg: SmtpConfig) {}

    private client(): Transporter {
        if (this.transporter) return this.transporter;
        const c = this.cfg;
        if (c.url) {
            this.transporter = nodemailer.createTransport(String(c.url));
            return this.transporter;
        }
        const port = Number(c.port ?? 587);
        // Laravel: scheme 'smtps' (or port 465) means implicit TLS; otherwise STARTTLS when offered.
        const secure = c.scheme ? c.scheme === 'smtps' : port === 465;
        const timeout = c.timeout ? Number(c.timeout) * 1000 : undefined;
        this.transporter = nodemailer.createTransport({
            host: String(c.host ?? '127.0.0.1'),
            port,
            secure,
            auth: c.username ? { user: String(c.username), pass: String(c.password ?? '') } : undefined,
            name: c.local_domain ? String(c.local_domain) : undefined,
            connectionTimeout: timeout,
            greetingTimeout: timeout,
            socketTimeout: timeout,
        });
        return this.transporter;
    }

    async send(message: Email, envelope?: Envelope): Promise<SentMessage> {
        const env = envelope ?? Envelope.create(message);
        try {
            const info = (await this.client().sendMail(mailOptions(message, env))) as { messageId?: string };
            const sent = new SentMessage(message, env);
            sent.setMessageId(info.messageId ?? '');
            return sent;
        } catch (e) {
            throw new TransportException(e instanceof Error ? e.message : String(e), { cause: e });
        }
    }
    toString(): string {
        return `smtp://${this.cfg.host ?? ''}`;
    }
}

/** What nodemailer needs to write the message. */
function mailOptions(message: Email, env: Envelope): SendMailOptions {
    return {
        from: message.getFrom()[0]?.toString(),
        to: message.getTo().map((a) => a.toString()),
        cc: message.getCc().map((a) => a.toString()),
        bcc: message.getBcc().map((a) => a.toString()),
        replyTo: message.getReplyTo().map((a) => a.toString()),
        subject: message.getSubject(),
        text: message.getTextBody() ?? undefined,
        html: message.getHtmlBody() ?? undefined,
        headers: message.getHeaders().toRecord(),
        attachments: message.attachments.map((a) => ({ filename: a.filename, content: a.content, contentType: a.contentType })),
        envelope: { from: env.getSender().getAddress(), to: env.getRecipients().map((r) => r.getAddress()) },
    };
}

/** escapeshellarg(). */
function shellArg(value: string): string {
    return `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * Symfony\Component\Mailer\Transport\SendmailTransport (mail.mailers.sendmail.path, by default
 * `/usr/sbin/sendmail -bs -i`). The command must have -bs or -t, as in Symfony.
 */
export class SendmailTransport implements Transport {
    constructor(private readonly command: string = '/usr/sbin/sendmail -bs') {
        if (!command.includes(' -bs') && !command.includes(' -t')) {
            throw new TransportException(`Unsupported sendmail command flags "${command}"; must be one of "-bs" or "-t" but can include additional flags.`);
        }
    }

    async send(message: Email, envelope?: Envelope): Promise<SentMessage> {
        const env = envelope ?? Envelope.create(message);
        const built = (await nodemailer.createTransport({ streamTransport: true, buffer: true, newline: 'unix' }).sendMail(mailOptions(message, env))) as {
            message: Buffer;
            messageId?: string;
        };
        const raw = built.message.toString('utf8');
        if (this.command.includes(' -bs')) await this.overSmtp(raw, env);
        else await this.piped(raw, env);
        const sent = new SentMessage(message, env);
        sent.setMessageId(built.messageId ?? '');
        return sent;
    }

    /** -t: pipe the message in; with recipients, -t is dropped and they follow `--`. */
    private async piped(raw: string, env: Envelope): Promise<void> {
        let command = this.command;
        const recipients = env.getRecipients().map((r) => r.getAddress());
        if (recipients.length) command = command.replace(' -t', '');
        if (!command.includes(' -f')) command += ` -f${shellArg(env.getSender().getAddress())}`;
        let body = raw.replace(/\r\n/g, '\n');
        if (!command.includes(' -i') && !command.includes(' -oi')) body = body.replace(/\n\./g, '\n..');
        if (recipients.length) command += ' --' + recipients.map((r) => ` ${shellArg(r)}`).join('');
        const child = spawn('/bin/sh', ['-c', command], { stdio: ['pipe', 'pipe', 'pipe'] });
        let stderr = '';
        child.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
        child.stdout.resume();
        const done = new Promise<number | null>((resolve, reject) => {
            child.on('error', reject);
            child.on('close', resolve);
        });
        child.stdin.on('error', () => undefined);
        child.stdin.end(body);
        let code: number | null;
        try {
            code = await done;
        } catch (e) {
            throw new TransportException(`Process could not be started: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
        }
        if (code !== 0) throw new TransportException(`Process failed with exit code ${String(code)}: ${stderr.trim()}`.trim());
    }

    /** -bs: an SMTP session over the command's stdin and stdout (Symfony's ProcessStream). */
    private async overSmtp(raw: string, env: Envelope): Promise<void> {
        const child = spawn('/bin/sh', ['-c', this.command], { stdio: ['pipe', 'pipe', 'pipe'] });
        child.stdin.on('error', () => undefined);
        let buffer = '';
        const waiting: ((line: string) => void)[] = [];
        const lines: string[] = [];
        let closed: Error | null = null;
        const deliver = () => {
            while (waiting.length && lines.length) waiting.shift()!(lines.shift()!);
            if (closed) while (waiting.length) waiting.shift()!('');
        };
        child.stdout.on('data', (d: Buffer) => {
            buffer += d.toString();
            let i: number;
            while ((i = buffer.indexOf('\n')) !== -1) {
                lines.push(buffer.slice(0, i).replace(/\r$/, ''));
                buffer = buffer.slice(i + 1);
            }
            deliver();
        });
        const exited = new Promise<void>((resolve) => child.on('close', () => resolve()));
        child.on('error', (e) => {
            closed = e;
            deliver();
        });
        child.on('close', () => {
            closed ??= new Error('the process ended');
            deliver();
        });
        const nextLine = () => new Promise<string>((resolve) => {
            waiting.push(resolve);
            deliver();
        });
        /** A full reply (continuation lines `250-...` up to `250 ...`), checked against the expected codes. */
        const reply = async (command: string, expected: number[]): Promise<void> => {
            let line = await nextLine();
            const text = [line];
            while (/^\d{3}-/.test(line)) text.push((line = await nextLine()));
            const code = Number.parseInt(line.slice(0, 3), 10);
            if (!expected.includes(code)) {
                const got = text.join('\n').trim();
                throw new TransportException(`Expected response code "${expected.join('/')}" but got ${got === '' ? 'an empty response' : `code "${code}", with message "${got}"`}${command ? ` (${command})` : ''}.`);
            }
        };
        const write = (line: string) => child.stdin.write(line + '\r\n');
        try {
            await reply('', [220]);
            write(`EHLO ${String(config('mail.mailers.smtp.local_domain', '') || '[127.0.0.1]')}`);
            await reply('EHLO', [250]);
            write(`MAIL FROM:<${env.getSender().getAddress()}>`);
            await reply('MAIL FROM', [250]);
            for (const r of env.getRecipients()) {
                write(`RCPT TO:<${r.getAddress()}>`);
                await reply('RCPT TO', [250, 251, 252]);
            }
            write('DATA');
            await reply('DATA', [354]);
            const data = raw.replace(/\r?\n/g, '\r\n').replace(/^\./gm, '..');
            child.stdin.write(data.endsWith('\r\n') ? data : data + '\r\n');
            write('.');
            await reply('DATA', [250]);
            write('QUIT');
            await reply('QUIT', [221]).catch(() => undefined);
        } catch (e) {
            child.kill();
            if (e instanceof TransportException) throw e;
            throw new TransportException(e instanceof Error ? e.message : String(e), { cause: e });
        } finally {
            child.stdin.end();
        }
        await exited;
    }

    toString(): string {
        return this.command.includes(' -bs') ? 'smtp://sendmail' : 'sendmail://default';
    }
}

/** Illuminate\Mail\Transport\ResendTransport over the Resend REST API. */
export class ResendTransport implements Transport {
    constructor(private readonly key: string) {}

    async send(message: Email, envelope?: Envelope): Promise<SentMessage> {
        const env = envelope ?? Envelope.create(message);
        const headers = message.getHeaders().toRecord();
        let response;
        try {
            response = await Http.withToken(this.key)
                .acceptJson()
                .asJson()
                .post('https://api.resend.com/emails', {
                    from: env.getSender().toString(),
                    to: message.getTo().map((a) => a.toString()),
                    cc: message.getCc().map((a) => a.toString()),
                    bcc: message.getBcc().map((a) => a.toString()),
                    reply_to: message.getReplyTo().map((a) => a.toString()),
                    subject: message.getSubject(),
                    html: message.getHtmlBody() ?? undefined,
                    text: message.getTextBody() ?? undefined,
                    headers: Object.keys(headers).length ? headers : undefined,
                    attachments: message.attachments.map((a) => ({
                        filename: a.filename,
                        content: Buffer.isBuffer(a.content) ? a.content.toString('base64') : Buffer.from(a.content).toString('base64'),
                        content_type: a.contentType,
                    })),
                });
        } catch (e) {
            throw new TransportException(`Request to the Resend API failed. Reason: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
        }
        if (!response.successful()) {
            const reason = (response.json('message') as string | null) ?? response.body();
            throw new TransportException(`Request to the Resend API failed. Reason: ${reason}`);
        }
        const sent = new SentMessage(message, env);
        sent.setMessageId(String(response.json('id') ?? ''));
        message.getHeaders().addTextHeader('X-Resend-Email-ID', String(response.json('id') ?? ''));
        return sent;
    }
    toString(): string {
        return 'resend';
    }
}

/**
 * Symfony's RoundRobinTransport / FailoverTransport: a transport that fails is marked
 * dead for `retryAfter` seconds and the next one is tried; all failing throws
 * "All transports failed.".
 */
export class RoundRobinTransport implements Transport {
    protected dead = new Map<number, number>();
    protected cursor = -1;

    constructor(
        protected readonly transports: Transport[],
        protected readonly retryAfter = 60,
    ) {
        if (transports.length === 0) throw new TransportException(`${this.constructor.name} must have at least one transport configured.`);
    }

    protected nextIndex(): number {
        this.cursor = (this.cursor + 1) % this.transports.length;
        return this.cursor;
    }

    protected startIndex(): number {
        return this.nextIndex();
    }

    async send(message: Email, envelope?: Envelope): Promise<SentMessage | void> {
        let lastError: unknown = null;
        const start = this.startIndex();
        for (let i = 0; i < this.transports.length; i++) {
            const index = (start + i) % this.transports.length;
            const deadUntil = this.dead.get(index);
            if (deadUntil !== undefined && deadUntil > nowMs()) continue;
            try {
                const result = await this.transports[index].send(message, envelope);
                this.dead.delete(index);
                return result;
            } catch (e) {
                lastError = e;
                this.dead.set(index, nowMs() + this.retryAfter * 1000);
            }
        }
        throw new TransportException('All transports failed.', { cause: lastError });
    }
    toString(): string {
        return `${this.name()}(${this.transports.map((t) => String(t)).join(' ')})`;
    }
    protected name(): string {
        return 'roundrobin';
    }
}

export class FailoverTransport extends RoundRobinTransport {
    /** Failover always starts from the first transport that isn't dead. */
    protected override startIndex(): number {
        return 0;
    }
    protected override name(): string {
        return 'failover';
    }
}

export type TransportFactory = (cfg: Record<string, unknown>, mailer: string) => Transport;

/** Builds the transport for a mailer's config (MailManager::createSymfonyTransport). */
export function createTransport(
    mailer: string,
    cfg: Record<string, unknown>,
    custom: Map<string, TransportFactory>,
    resolveMailer: (name: string) => Transport,
): Transport {
    const name = String(cfg.transport ?? '');
    const factory = custom.get(name);
    if (factory) return factory(cfg, mailer);
    switch (name) {
        case 'smtp':
            return new SmtpTransport(cfg as SmtpConfig);
        case 'log':
            return new LogTransport((cfg.channel as string | null | undefined) ?? null);
        case 'array':
            return new ArrayTransport();
        case 'resend': {
            const key = String(cfg.key ?? config('services.resend.key', '') ?? '');
            return new ResendTransport(key);
        }
        case 'failover':
            return new FailoverTransport(((cfg.mailers as string[]) ?? []).map((m) => resolveMailer(m)), Number(cfg.retry_after ?? 60));
        case 'roundrobin':
            return new RoundRobinTransport(((cfg.mailers as string[]) ?? []).map((m) => resolveMailer(m)), Number(cfg.retry_after ?? 60));
        case 'sendmail':
            return new SendmailTransport(String(cfg.path ?? config('mail.sendmail', '') ?? '') || undefined);
        case 'ses':
        case 'ses-v2':
        case 'postmark':
        case 'mailgun':
            // The Laravel app has neither the AWS SDK nor Symfony's Postmark or Mailgun bridge installed.
            throw new TransportException(`The [${name}] mail transport needs a package the app does not install (mailer [${mailer}]). Use smtp, sendmail, resend, failover or roundrobin.`);
        default:
            throw new Error(`Unsupported mail transport [${name}].`);
    }
}
