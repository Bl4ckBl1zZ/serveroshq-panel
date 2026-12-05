/**
 * Laravel's Log facade, logger() and report() (Illuminate\Log\LogManager, Monolog's
 * line format, Illuminate\Foundation\Exceptions\Handler::report).
 *
 *   Log.warning('Install ping: down');                 // Log::warning(...)
 *   Log.channel('stderr').info('hello', { id: 1 });    // Log::channel(...)
 *   report(error);                                     // report($e)
 *
 *   // tests (Log::spy() / Log::shouldHaveReceived(...))
 *   Log.spy();
 *   ...
 *   Log.shouldHaveReceived('warning').withArgs((message: string) => message.startsWith('Install ping:')).twice();
 *
 * Channels follow config/logging.php, with Monolog's handlers:
 *   stack       the channels in LOG_STACK (default `single`)
 *   single      storage/logs/laravel.log
 *   daily       laravel-YYYY-MM-DD.log, keeping `max_files` (RotatingFileHandler); monthly: -YYYY-MM
 *   monolog     StreamHandler (stderr / stdout / a path), SyslogUdpHandler (papertrail), NullHandler
 *   slack       a Slack webhook (SlackWebhookHandler: one attachment with the level and context)
 *   syslog      the system log through logger(1) (PHP's syslog(); ident: the app name in snake-case)
 *   errorlog    stderr (PHP's error_log() goes to the SAPI's stderr)
 *   sentry      the Sentry SDK, when started: an event per record (sentry-laravel's LogChannel)
 *   sentry_logs Sentry's structured logs (sentry-laravel's LogsHandler)
 */
import { spawn } from 'node:child_process';
import dgram from 'node:dgram';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app, facade } from '@/server/laravel/container';
import { config } from '@/server/laravel/config';
import { env } from '@/server/laravel/env';
import { now } from '@/server/laravel/clock';
import { storagePath } from '@/server/laravel/paths';

export type LogLevel = 'emergency' | 'alert' | 'critical' | 'error' | 'warning' | 'notice' | 'info' | 'debug';
export type LogContext = Record<string, unknown>;

const LEVELS: LogLevel[] = ['debug', 'info', 'notice', 'warning', 'error', 'critical', 'alert', 'emergency'];

interface Writer {
    write(level: LogLevel, message: string, context: LogContext): void;
}

/** One logger (a channel): the Monolog-like methods. */
export class Logger {
    constructor(
        readonly name: string,
        private readonly writers: Writer[],
        private readonly minLevel: LogLevel = 'debug',
    ) {}

    log(level: LogLevel, message: unknown, context: LogContext = {}): void {
        if (LEVELS.indexOf(level) < LEVELS.indexOf(this.minLevel)) return;
        const text = interpolate(stringify(message), context);
        for (const w of this.writers) {
            try {
                w.write(level, text, context);
            } catch {
                // Logging must never become the failure (Monolog swallows handler errors in stacks).
            }
        }
    }
    emergency(message: unknown, context?: LogContext): void { this.log('emergency', message, context); }
    alert(message: unknown, context?: LogContext): void { this.log('alert', message, context); }
    critical(message: unknown, context?: LogContext): void { this.log('critical', message, context); }
    error(message: unknown, context?: LogContext): void { this.log('error', message, context); }
    warning(message: unknown, context?: LogContext): void { this.log('warning', message, context); }
    notice(message: unknown, context?: LogContext): void { this.log('notice', message, context); }
    info(message: unknown, context?: LogContext): void { this.log('info', message, context); }
    debug(message: unknown, context?: LogContext): void { this.log('debug', message, context); }
}

function stringify(message: unknown): string {
    if (typeof message === 'string') return message;
    if (message instanceof Error) return `${message.name}: ${message.message}`;
    try {
        return JSON.stringify(message);
    } catch {
        return String(message);
    }
}

/** PsrLogMessageProcessor: `{key}` placeholders filled from the context. */
function interpolate(message: string, context: LogContext): string {
    if (!message.includes('{')) return message;
    return message.replace(/\{([A-Za-z0-9_.]+)\}/g, (whole, key: string) => {
        const v = context[key];
        if (v === undefined) return whole;
        return v === null || ['string', 'number', 'boolean'].includes(typeof v) ? String(v ?? '') : stringify(v);
    });
}

/**
 * Monolog's NormalizerFormatter, roughly: errors as {class, message, stack}, BigInt as a string,
 * a circular reference or anything deeper than 9 levels as a note, so the line is still written.
 */
function normalizeValue(value: unknown, depth: number, stack: object[]): unknown {
    if (typeof value === 'bigint') return value.toString();
    if (value === null || typeof value !== 'object') return value;
    if (stack.includes(value)) return '[circular reference]';
    if (depth > 9) return 'Over 9 levels deep, aborting normalization';
    if (value instanceof Error) return { class: value.name, message: value.message, stack: value.stack };
    const json = (value as { toJSON?: unknown }).toJSON;
    if (typeof json === 'function') {
        const replaced: unknown = json.call(value);
        if (replaced !== value) return normalizeValue(replaced, depth, stack);
    }
    stack.push(value);
    try {
        if (Array.isArray(value)) return value.map((v) => normalizeValue(v, depth + 1, stack));
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(value)) out[k] = normalizeValue(v, depth + 1, stack);
        return out;
    } finally {
        stack.pop();
    }
}

function contextJson(context: LogContext): string {
    if (Object.keys(context).length === 0) return '[]';
    try {
        return JSON.stringify(normalizeValue(context, 0, []));
    } catch {
        return '{"context":"[unserializable]"}';
    }
}

/** Monolog's LineFormatter: `[2026-01-01 10:00:00] local.INFO: message {"a":1} []`. */
export function formatLine(level: LogLevel, message: string, context: LogContext, environment = String(config('app.env', env('APP_ENV', 'production')))): string {
    return `[${now().format('Y-m-d H:i:s')}] ${environment}.${level.toUpperCase()}: ${message} ${contextJson(context)} []\n`;
}

class FileWriter implements Writer {
    constructor(private readonly file: () => string) {}
    write(level: LogLevel, message: string, context: LogContext): void {
        const file = this.file();
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.appendFileSync(file, formatLine(level, message, context));
    }
}

class StreamWriter implements Writer {
    write(level: LogLevel, message: string, context: LogContext): void {
        process.stderr.write(formatLine(level, message, context));
    }
}

class NullWriter implements Writer {
    write(): void {}
}

/** A Monolog handler with its own minimum level (the channel's `level`). */
class LeveledWriter implements Writer {
    constructor(
        private readonly inner: Writer,
        private readonly minLevel: LogLevel,
    ) {}
    write(level: LogLevel, message: string, context: LogContext): void {
        if (LEVELS.indexOf(level) >= LEVELS.indexOf(this.minLevel)) this.inner.write(level, message, context);
    }
}

/**
 * Monolog's RotatingFileHandler: `laravel-2026-12-04.log` (daily) or `laravel-2026-12.log`
 * (monthly); when it starts a file, files of the same pattern beyond `maxFiles` (newest kept)
 * are deleted. maxFiles 0 keeps everything.
 */
export class RotatingFileWriter implements Writer {
    private current: string | null = null;
    constructor(
        private readonly base: string,
        private readonly maxFiles: number,
        private readonly perMonth = false,
    ) {}
    file(): string {
        const ext = path.extname(this.base);
        const stem = ext ? this.base.slice(0, -ext.length) : this.base;
        return `${stem}-${now().format(this.perMonth ? 'Y-m' : 'Y-m-d')}${ext}`;
    }
    write(level: LogLevel, message: string, context: LogContext): void {
        const file = this.file();
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const rotate = this.current !== file;
        this.current = file;
        fs.appendFileSync(file, formatLine(level, message, context));
        if (rotate) this.rotate();
    }
    private rotate(): void {
        if (this.maxFiles <= 0) return;
        const dir = path.dirname(this.base);
        const ext = path.extname(this.base);
        const stem = path.basename(this.base, ext);
        const date = this.perMonth ? '\\d{4}-\\d{2}' : '\\d{4}-\\d{2}-\\d{2}';
        const pattern = new RegExp(`^${stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-${date}${ext.replace('.', '\\.')}$`);
        let files: string[];
        try {
            files = fs.readdirSync(dir).filter((f) => pattern.test(f));
        } catch {
            return;
        }
        files.sort().reverse();
        for (const old of files.slice(this.maxFiles)) {
            try {
                fs.unlinkSync(path.join(dir, old));
            } catch {
                // Monolog ignores a file it can't delete.
            }
        }
    }
}

const MONOLOG_LEVEL: Record<LogLevel, number> = { debug: 100, info: 200, notice: 250, warning: 300, error: 400, critical: 500, alert: 550, emergency: 600 };
const SYSLOG_SEVERITY: Record<LogLevel, number> = { debug: 7, info: 6, notice: 5, warning: 4, error: 3, critical: 2, alert: 1, emergency: 0 };

/** Monolog's normalized context: what LineFormatter and SlackRecord print. */
function normalized(context: LogContext): Record<string, unknown> {
    return JSON.parse(contextJson(context) === '[]' ? '{}' : contextJson(context)) as Record<string, unknown>;
}

/** Monolog's SlackWebhookHandler with Laravel's options (attachment, not short, context on). */
export class SlackWriter implements Writer {
    constructor(private readonly cfg: { url?: string | null; channel?: string | null; username?: string | null; emoji?: string | null; short?: boolean; context?: boolean; attachment?: boolean }) {}
    payload(level: LogLevel, message: string, context: LogContext): Record<string, unknown> {
        const c = this.cfg;
        const username = c.username ?? 'Laravel';
        const emoji = c.emoji ?? ':boom:';
        const data: Record<string, unknown> = {};
        if (username) data.username = username;
        if (c.channel) data.channel = c.channel;
        const field = (title: string, value: unknown) => ({
            title: title.charAt(0).toUpperCase() + title.slice(1),
            value: value !== null && typeof value === 'object' ? '```' + JSON.stringify(value, null, 4) + '```' : String(value),
            short: false,
        });
        if (c.attachment ?? true) {
            const n = MONOLOG_LEVEL[level];
            const attachment: Record<string, unknown> = {
                fallback: message,
                text: message,
                color: n >= 400 ? 'danger' : n >= 300 ? 'warning' : n >= 200 ? 'good' : '#e3e4e6',
                fields: [] as unknown[],
                mrkdwn_in: ['fields'],
                ts: Math.floor(now().getTimestamp()),
                footer: username,
                footer_icon: emoji,
            };
            const fields = attachment.fields as unknown[];
            if (c.short) attachment.title = level.toUpperCase();
            else {
                attachment.title = 'Message';
                fields.push(field('Level', level.toUpperCase()));
            }
            const ctx = normalized(context);
            if ((c.context ?? true) && Object.keys(ctx).length) {
                if (c.short) fields.push(field('context', ctx));
                else for (const [k, v] of Object.entries(ctx)) fields.push(field(k, v));
            }
            data.attachments = [attachment];
        } else data.text = message;
        if (emoji) {
            if (/^https?:\/\//.test(emoji)) data.icon_url = emoji;
            else data.icon_emoji = `:${emoji.replace(/^:+|:+$/g, '')}:`;
        }
        return data;
    }
    write(level: LogLevel, message: string, context: LogContext): void {
        if (!this.cfg.url) return;
        void fetch(String(this.cfg.url), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(this.payload(level, message, context)) }).catch(() => undefined);
    }
}

/** Monolog's SyslogUdpHandler (RFC 5424), as the papertrail channel uses it. */
export class SyslogUdpWriter implements Writer {
    private socket: dgram.Socket | null = null;
    constructor(
        private readonly host: string,
        private readonly port: number,
        private readonly facility = 8,
        private readonly ident = 'php',
    ) {}
    lines(level: LogLevel, message: string, context: LogContext): string[] {
        const priority = this.facility + SYSLOG_SEVERITY[level];
        const environment = String(config('app.env', env('APP_ENV', 'production')));
        const header = `<${priority}>1 ${now().format('Y-m-d\\TH:i:sP')} ${os.hostname()} ${this.ident} ${process.pid} - - `;
        const body = `${environment}.${level.toUpperCase()}: ${message} ${contextJson(context)} []`;
        return body.split(/\r?\n/).filter((l) => l !== '').map((l) => header + l);
    }
    write(level: LogLevel, message: string, context: LogContext): void {
        if (!this.host || !this.port) return;
        this.socket ??= dgram.createSocket(this.host.includes(':') ? 'udp6' : 'udp4');
        this.socket.unref();
        for (const line of this.lines(level, message, context)) this.socket.send(line.slice(0, 65023), this.port, this.host, () => undefined);
    }
}

/** Monolog's SyslogHandler: PHP's syslog() with the app name as ident, through logger(1). */
export class SyslogWriter implements Writer {
    constructor(
        private readonly ident: string,
        private readonly facility: number,
    ) {}
    write(level: LogLevel, message: string, context: LogContext): void {
        const environment = String(config('app.env', env('APP_ENV', 'production')));
        const priority = String(this.facility + SYSLOG_SEVERITY[level]);
        try {
            const child = spawn('logger', ['-t', `${this.ident}[${process.pid}]`, '-p', priority, '--', `${environment}.${level.toUpperCase()}: ${message} ${contextJson(context)} []`], { stdio: 'ignore' });
            child.on('error', () => undefined);
            child.unref();
        } catch {
            // No logger(1): nothing to write to, as syslog() without a daemon.
        }
    }
}

type SentryLike = {
    captureMessage?: (message: string, level?: string) => unknown;
    captureException?: (error: unknown) => unknown;
    withScope?: (fn: (scope: { setExtras(extras: Record<string, unknown>): void; setLevel(level: string): void }) => void) => void;
    logger?: Record<string, ((message: string, attributes?: Record<string, unknown>) => void) | undefined>;
};

function sentrySdk(): SentryLike | null {
    const state = (globalThis as unknown as Record<symbol, { sdk: SentryLike | null } | undefined>)[Symbol.for('serveros.sentry')];
    return state?.sdk ?? null;
}

const SENTRY_LEVEL: Record<LogLevel, string> = { debug: 'debug', info: 'info', notice: 'info', warning: 'warning', error: 'error', critical: 'fatal', alert: 'fatal', emergency: 'fatal' };

/** sentry-laravel's `sentry` channel: each record an event (an exception in context: that exception). */
export class SentryWriter implements Writer {
    write(level: LogLevel, message: string, context: LogContext): void {
        const sdk = sentrySdk();
        if (!sdk) return;
        const { exception, ...extras } = context;
        const send = () => (exception instanceof Error ? sdk.captureException?.(exception) : sdk.captureMessage?.(message, SENTRY_LEVEL[level]));
        if (!sdk.withScope) return void send();
        sdk.withScope((scope) => {
            scope.setLevel(SENTRY_LEVEL[level]);
            if (Object.keys(extras).length) scope.setExtras(normalized(extras));
            send();
        });
    }
}

/** sentry-laravel's `sentry_logs` channel: Sentry's structured logs (sentry.enable_logs). */
export class SentryLogsWriter implements Writer {
    write(level: LogLevel, message: string, context: LogContext): void {
        const log = sentrySdk()?.logger;
        if (!log) return;
        const method = { debug: 'debug', info: 'info', notice: 'info', warning: 'warn', error: 'error', critical: 'fatal', alert: 'fatal', emergency: 'fatal' }[level];
        log[method]?.(message, normalized(context));
    }
}

/** Str::snake($name, '-'). */
function snakeIdent(name: string): string {
    return name
        .replace(/\s+/g, '')
        .replace(/(.)(?=[A-Z])/g, '$1-')
        .toLowerCase();
}

type ChannelConfig = {
    driver?: string;
    path?: string;
    level?: string;
    channels?: string[] | string;
    handler?: string;
    handler_with?: Record<string, unknown>;
    max_files?: number | string;
    days?: number | string;
    facility?: number | string;
    url?: string | null;
    channel?: string | null;
    username?: string | null;
    emoji?: string | null;
    short?: boolean;
    context?: boolean;
    attachment?: boolean;
};

function channelConfig(name: string): ChannelConfig {
    const fromConfig = config<ChannelConfig | undefined>(`logging.channels.${name}`);
    if (fromConfig) return fromConfig;
    // Defaults from config/logging.php when the config file isn't ported/loaded.
    const level = String(env('LOG_LEVEL', 'debug'));
    switch (name) {
        case 'stack':
            return { driver: 'stack', channels: String(env('LOG_STACK', 'single')).split(',') };
        case 'single':
            return { driver: 'single', path: storagePath('logs/laravel.log'), level };
        case 'daily':
            return { driver: 'daily', path: storagePath('logs/laravel.log'), level };
        case 'stderr':
            return { driver: 'monolog', level };
        case 'errorlog':
            return { driver: 'errorlog', level };
        case 'null':
            return { driver: 'monolog' };
        default:
            return { driver: 'monolog', level };
    }
}

function writersFor(name: string, depth = 0): Writer[] {
    const cfg = channelConfig(name);
    switch (cfg.driver) {
        case 'stack': {
            if (depth > 3) return [];
            const channels = Array.isArray(cfg.channels) ? cfg.channels : String(cfg.channels ?? 'single').split(',');
            // Each channel of a stack keeps its own level (a Monolog handler's level).
            return channels
                .map((c) => c.trim())
                .filter(Boolean)
                .flatMap((c) => {
                    const level = channelConfig(c).level as LogLevel | undefined;
                    return writersFor(c, depth + 1).map((w) => (level && LEVELS.includes(level) ? new LeveledWriter(w, level) : w));
                });
        }
        case 'single':
            return [new FileWriter(() => cfg.path ?? storagePath('logs/laravel.log'))];
        case 'daily':
            return [new RotatingFileWriter(cfg.path ?? storagePath('logs/laravel.log'), Number(cfg.max_files ?? cfg.days ?? 7))];
        case 'monthly':
            return [new RotatingFileWriter(cfg.path ?? storagePath('logs/laravel.log'), Number(cfg.max_files ?? 3), true)];
        case 'slack':
            return [new SlackWriter(cfg)];
        case 'syslog':
            return [new SyslogWriter(snakeIdent(String(config('app.name', 'Laravel') ?? 'Laravel')), Number(cfg.facility ?? 8))];
        case 'errorlog':
            return [new StreamWriter()];
        case 'sentry':
            return [new SentryWriter()];
        case 'sentry_logs':
            return [new SentryLogsWriter()];
        case 'monolog':
            return [monologHandler(name, cfg)];
        default:
            // A driver this app's config doesn't name (Log::extend has no caller in app/): stderr.
            return name === 'null' ? [new NullWriter()] : [new StreamWriter()];
    }
}

/** The `monolog` driver's handler: the three config/logging.php names. */
function monologHandler(name: string, cfg: ChannelConfig): Writer {
    const handler = String(cfg.handler ?? '').replace(/^\\+/, '');
    const withArgs = cfg.handler_with ?? {};
    if (handler === 'Monolog\\Handler\\NullHandler' || (!handler && name === 'null')) return new NullWriter();
    if (handler === 'Monolog\\Handler\\SyslogUdpHandler') {
        return new SyslogUdpWriter(String(withArgs.host ?? ''), Number(withArgs.port ?? 514), Number(withArgs.facility ?? 8), String(withArgs.ident ?? 'php'));
    }
    if (handler === 'Monolog\\Handler\\StreamHandler') {
        const stream = String(withArgs.stream ?? 'php://stderr');
        if (stream === 'php://stdout' || stream === 'php://output') return { write: (l, m, c) => void process.stdout.write(formatLine(l, m, c)) };
        if (stream !== 'php://stderr') return new FileWriter(() => stream);
    }
    return new StreamWriter();
}

export class LogManager {
    private channels = new Map<string, Logger>();

    channel(name?: string | null): Logger {
        const channel = name ?? String(config('logging.default', env('LOG_CHANNEL', 'stack')) ?? 'stack');
        let logger = this.channels.get(channel);
        if (!logger) {
            const level = channelConfig(channel).level as LogLevel | undefined;
            logger = new Logger(channel, writersFor(channel), level && LEVELS.includes(level) ? level : 'debug');
            this.channels.set(channel, logger);
        }
        return logger;
    }
    driver(name?: string | null): Logger {
        return this.channel(name);
    }
    /** Log::stack([...]). */
    stack(channels: string[]): Logger {
        return new Logger('stack', channels.flatMap((c) => writersFor(c)));
    }
    log(level: LogLevel, message: unknown, context?: LogContext): void { this.channel().log(level, message, context); }
    emergency(message: unknown, context?: LogContext): void { this.channel().emergency(message, context); }
    alert(message: unknown, context?: LogContext): void { this.channel().alert(message, context); }
    critical(message: unknown, context?: LogContext): void { this.channel().critical(message, context); }
    error(message: unknown, context?: LogContext): void { this.channel().error(message, context); }
    warning(message: unknown, context?: LogContext): void { this.channel().warning(message, context); }
    notice(message: unknown, context?: LogContext): void { this.channel().notice(message, context); }
    info(message: unknown, context?: LogContext): void { this.channel().info(message, context); }
    debug(message: unknown, context?: LogContext): void { this.channel().debug(message, context); }

    /** Log::spy(): record calls (still writes nothing) so tests can assert on them. */
    spy(): LogSpy {
        return app.instance('log', new LogSpy());
    }
    shouldHaveReceived(method: string): SpyExpectation {
        throw new Error(`Log::shouldHaveReceived('${method}') needs Log::spy() first.`);
    }
    shouldNotHaveReceived(method: string): void {
        throw new Error(`Log::shouldNotHaveReceived('${method}') needs Log::spy() first.`);
    }
}

export interface LoggedCall {
    method: string;
    args: unknown[];
}

/**
 * Mockery-style spy expectation: every chained call re-verifies, so
 * `shouldHaveReceived('warning')` alone asserts "at least once" and
 * `.withArgs(fn).twice()` asserts exactly two matching calls.
 */
export class SpyExpectation {
    private matcher: ((...args: unknown[]) => boolean) | null = null;
    private expected: number | null = null;

    constructor(
        private readonly spy: LogSpy,
        private readonly method: string,
    ) {
        this.verify();
    }

    withArgs(...expected: unknown[]): this {
        if (expected.length === 1 && typeof expected[0] === 'function') {
            this.matcher = expected[0] as (...args: unknown[]) => boolean;
        } else {
            this.matcher = (...args: unknown[]) => expected.every((e, i) => JSON.stringify(e) === JSON.stringify(args[i]));
        }
        this.verify();
        return this;
    }
    with(...expected: unknown[]): this {
        return this.withArgs(...expected);
    }
    once(): this { return this.times(1); }
    twice(): this { return this.times(2); }
    times(n: number): this {
        this.expected = n;
        this.verify();
        return this;
    }

    private verify(): void {
        const calls = this.spy.calls.filter((c) => c.method === this.method && (this.matcher === null || this.matcher(...c.args)));
        const ok = this.expected === null ? calls.length > 0 : calls.length === this.expected;
        if (!ok) {
            const want = this.expected === null ? 'at least 1' : String(this.expected);
            const seen = this.spy.calls.map((c) => `${c.method}(${c.args.map((a) => stringify(a)).join(', ')})`).join('\n  ');
            throw new Error(
                `Method ${this.method}(${this.matcher ? '<matching args>' : '<any>'}) from Log should be called ${want} times but called ${calls.length} times.` +
                    (seen ? `\nCalls:\n  ${seen}` : ''),
            );
        }
    }
}

export class LogSpy extends LogManager {
    readonly calls: LoggedCall[] = [];

    private record(method: string, args: unknown[]): void {
        this.calls.push({ method, args });
    }
    override channel(name?: string | null): Logger {
        this.record('channel', [name]);
        // eslint-disable-next-line @typescript-eslint/no-this-alias
        const spy = this;
        const logger = new Logger(name ?? 'spy', []);
        for (const level of LEVELS) {
            (logger as unknown as Record<string, unknown>)[level] = (message: unknown, context: LogContext = {}) => spy.record(level, [message, context]);
        }
        logger.log = (level: LogLevel, message: unknown, context: LogContext = {}) => spy.record(level, [message, context]);
        return logger;
    }
    override log(level: LogLevel, message: unknown, context: LogContext = {}): void { this.record('log', [level, message, context]); }
    override emergency(message: unknown, context: LogContext = {}): void { this.record('emergency', [message, context]); }
    override alert(message: unknown, context: LogContext = {}): void { this.record('alert', [message, context]); }
    override critical(message: unknown, context: LogContext = {}): void { this.record('critical', [message, context]); }
    override error(message: unknown, context: LogContext = {}): void { this.record('error', [message, context]); }
    override warning(message: unknown, context: LogContext = {}): void { this.record('warning', [message, context]); }
    override notice(message: unknown, context: LogContext = {}): void { this.record('notice', [message, context]); }
    override info(message: unknown, context: LogContext = {}): void { this.record('info', [message, context]); }
    override debug(message: unknown, context: LogContext = {}): void { this.record('debug', [message, context]); }
    override spy(): LogSpy {
        return this;
    }
    override shouldHaveReceived(method: string): SpyExpectation {
        return new SpyExpectation(this, method);
    }
    override shouldNotHaveReceived(method: string): void {
        const n = this.calls.filter((c) => c.method === method).length;
        if (n > 0) throw new Error(`Method ${method}(<any>) from Log should not be called, but was called ${n} times.`);
    }
}

export const Log = facade<LogManager>('log', () => new LogManager());

/** logger(): the default channel, or log a debug message when given one. */
export function logger(): LogManager;
export function logger(message: string, context?: LogContext): void;
export function logger(message?: string, context: LogContext = {}): LogManager | void {
    if (message === undefined) return Log.getFacadeRoot();
    Log.debug(message, context);
}

/**
 * Exception reporters registered by the app (bootstrap/app.php's `$exceptions->report(...)`,
 * Sentry); report() calls each. An async reporter's promise is kept until it settles:
 * `await settleReports()` waits for them (tests, before process exit).
 */
const reporters: ((error: unknown) => unknown)[] = [];
const pendingReports = new Set<Promise<unknown>>();
export function reportUsing(reporter: (error: unknown) => unknown): () => void {
    reporters.push(reporter);
    return () => {
        const i = reporters.indexOf(reporter);
        if (i >= 0) reporters.splice(i, 1);
    };
}

/** report($e): log the exception at error level with its trace (Handler::report). */
export function report(error: unknown): void {
    const message = error instanceof Error ? error.message : stringify(error);
    Log.error(message, { exception: error });
    for (const r of reporters) {
        try {
            const result = r(error);
            if (result instanceof Promise) {
                const tracked = result.catch(() => undefined).finally(() => pendingReports.delete(tracked));
                pendingReports.add(tracked);
            }
        } catch {
            // A broken reporter must not hide the original error.
        }
    }
}

/** Wait for async reporters started by report() to finish. */
export async function settleReports(): Promise<void> {
    while (pendingReports.size > 0) await Promise.all([...pendingReports]);
}

/** rescue(fn, fallback): run fn, report and return the fallback on failure. */
export async function rescue<T, F = null>(fn: () => T | Promise<T>, fallback?: F | ((e: unknown) => F), shouldReport = true): Promise<T | F | null> {
    try {
        return await fn();
    } catch (e) {
        if (shouldReport) report(e);
        if (typeof fallback === 'function') return (fallback as (e: unknown) => F)(e);
        return (fallback ?? null) as F | null;
    }
}
