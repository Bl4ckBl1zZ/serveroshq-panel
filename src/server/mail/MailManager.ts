/**
 * The Mail facade (Illuminate\Mail\MailManager + Mailer + PendingMail) and its fake
 * (Illuminate\Support\Testing\Fakes\MailFake).
 *
 *   await Mail.to('ada@example.com').send(new TestEmail());
 *   await Mail.to(subscriber.email).queue(new StatusPageUpdate(...));
 *   await Mail.mailer('smtp').raw('Hello', (m) => m.to('ada@example.com').subject('Test'));
 *   Mail.extend('memory', () => transport);   // custom transport by name
 *   Mail.purge('smtp');                       // forget a resolved mailer (config changed)
 *
 *   // tests
 *   Mail.fake();
 *   Mail.assertQueued(StatusSubscribeConfirm, (mail) => mail.hasTo('ada@example.com'));
 *   Mail.assertQueued(StatusPageUpdate, 2);
 *   Mail.assertNothingSent();
 *
 * Mailers and transports are resolved from config at send time, so tests can
 * `Mail.extend(...)` then `setConfig({ 'mail.default': ... })`. A successful send fires
 * MessageSending / MessageSent; transport errors bubble (failover, MailHealth::record).
 */
import { AssertionError } from 'node:assert';
import { app, facade } from '@/server/laravel/container';
import { config } from '@/server/laravel/config';
import { Job } from '@/server/queue/Job';
import { Queue } from '@/server/queue/QueueManager';
import { Address, Email, Envelope, SentMessage, addresses, type AddressInput } from './Email';
import { Mailable, shouldQueueMailable } from './Mailable';
import { createTransport, type Transport, type TransportFactory } from './transports';

/** Illuminate\Mail\Message: what raw()/send() callbacks receive. */
export class Message {
    constructor(readonly email: Email) {}

    to(address: AddressInput, name: string | null = null): this {
        this.email.addTo(...addresses(address, name));
        return this;
    }
    cc(address: AddressInput, name: string | null = null): this {
        this.email.cc(...this.email.getCc(), ...addresses(address, name));
        return this;
    }
    bcc(address: AddressInput, name: string | null = null): this {
        this.email.bcc(...this.email.getBcc(), ...addresses(address, name));
        return this;
    }
    replyTo(address: AddressInput, name: string | null = null): this {
        this.email.replyTo(...this.email.getReplyTo(), ...addresses(address, name));
        return this;
    }
    from(address: AddressInput, name: string | null = null): this {
        this.email.from(...addresses(address, name));
        return this;
    }
    subject(subject: string): this {
        this.email.subject(subject);
        return this;
    }
    getSymfonyMessage(): Email {
        return this.email;
    }
}

/** Illuminate\Mail\SendQueuedMailable: the job that sends a queued mailable. */
export class SendQueuedMailable extends Job {
    static override phpClass = 'Illuminate\\Mail\\SendQueuedMailable';

    constructor(public mailable: Mailable) {
        super();
        this.tries = mailable.tries ?? null;
        this.timeout = mailable.timeout ?? null;
        this.connection = mailable.connection;
        this.queue = mailable.queue;
        this.dispatchAfterCommit = mailable.dispatchAfterCommit;
    }

    override async handle(): Promise<void> {
        // Mailable::send: deliver now, without the ShouldQueue check that queued this job.
        await Mail.realManager().mailer(this.mailable.mailerName).sendNow(this.mailable);
    }

    displayName(): string {
        return (this.mailable.constructor as typeof Mailable).phpClass;
    }
}

export class Mailer {
    constructor(
        readonly name: string,
        protected readonly transport: Transport,
    ) {}

    getSymfonyTransport(): Transport {
        return this.transport;
    }

    to(address: AddressInput, name: string | null = null): PendingMail {
        return new PendingMail(this).to(address, name);
    }
    cc(address: AddressInput, name: string | null = null): PendingMail {
        return new PendingMail(this).cc(address, name);
    }
    bcc(address: AddressInput, name: string | null = null): PendingMail {
        return new PendingMail(this).bcc(address, name);
    }

    /** Send a mailable now (or queue it when it's ShouldQueue). */
    async send(mailable: Mailable): Promise<SentMessage | null> {
        if (shouldQueueMailable(mailable)) {
            await this.queue(mailable);
            return null;
        }
        return this.sendNow(mailable);
    }

    /** Send a mailable now, even when it's ShouldQueue (what the queued job does). */
    async sendNow(mailable: Mailable): Promise<SentMessage | null> {
        mailable.mailerName ??= this.name;
        return this.sendEmail(await mailable.buildEmail(), { mailable });
    }

    /** Push the mailable onto the queue (Mailable::queue). */
    async queue(mailable: Mailable, queue: string | null = null): Promise<void> {
        mailable.mailerName ??= this.name;
        if (queue) mailable.onQueue(queue);
        const job = new SendQueuedMailable(mailable);
        const connection = Queue.connection(mailable.connection);
        if (mailable.delaySeconds !== null && mailable.delaySeconds !== undefined) await connection.later(mailable.delaySeconds, job, mailable.queue);
        else await connection.push(job, mailable.queue);
    }

    async later(delay: number | Date, mailable: Mailable): Promise<void> {
        mailable.delay(delay);
        await this.queue(mailable);
    }

    /** Mail::raw($text, fn (Message $m) => ...). */
    async raw(text: string, callback: (message: Message) => unknown): Promise<SentMessage | null> {
        const email = new Email().text(text);
        email.from(...addresses({ address: config('mail.from.address') as string, name: (config('mail.from.name') as string | null) ?? '' }));
        await callback(new Message(email));
        return this.sendEmail(email, {});
    }

    /** Mail::html($html, $callback). */
    async html(html: string, callback: (message: Message) => unknown): Promise<SentMessage | null> {
        const email = new Email().html(html);
        email.from(...addresses({ address: config('mail.from.address') as string, name: (config('mail.from.name') as string | null) ?? '' }));
        await callback(new Message(email));
        return this.sendEmail(email, {});
    }

    /** Hand a built message to the transport, with MessageSending/MessageSent around it. */
    async sendEmail(email: Email, data: Record<string, unknown>): Promise<SentMessage | null> {
        const { Event, MessageSending, MessageSent } = await import('@/server/events');
        const responses = (await Event.dispatch(new MessageSending(email, data))) as unknown[];
        if (Array.isArray(responses) && responses.includes(false)) return null;
        const result = await this.transport.send(email, Envelope.create(email));
        const sent = result instanceof SentMessage ? result : new SentMessage(email);
        await Event.dispatch(new MessageSent(sent, data));
        return sent;
    }
}

export class PendingMail {
    private toList: AddressInput[] = [];
    private ccList: AddressInput[] = [];
    private bccList: AddressInput[] = [];
    private localeValue: string | null = null;

    constructor(protected readonly mailer: { send(m: Mailable): Promise<unknown>; queue(m: Mailable): Promise<unknown>; later(d: number | Date, m: Mailable): Promise<unknown> }) {}

    to(address: AddressInput, name: string | null = null): this {
        this.toList.push(name === null ? address : addresses(address, name));
        return this;
    }
    cc(address: AddressInput, name: string | null = null): this {
        this.ccList.push(name === null ? address : addresses(address, name));
        return this;
    }
    bcc(address: AddressInput, name: string | null = null): this {
        this.bccList.push(name === null ? address : addresses(address, name));
        return this;
    }
    locale(locale: string): this {
        this.localeValue = locale;
        return this;
    }

    protected fill(mailable: Mailable): Mailable {
        for (const a of this.toList) mailable.to(a);
        for (const a of this.ccList) mailable.cc(a);
        for (const a of this.bccList) mailable.bcc(a);
        if (this.localeValue) mailable.setLocale(this.localeValue);
        return mailable;
    }

    /** Send now, or queue when the mailable is ShouldQueue. */
    async send(mailable: Mailable): Promise<unknown> {
        return this.mailer.send(this.fill(mailable));
    }
    async queue(mailable: Mailable): Promise<unknown> {
        return this.mailer.queue(this.fill(mailable));
    }
    async later(delay: number | Date, mailable: Mailable): Promise<unknown> {
        return this.mailer.later(delay, this.fill(mailable));
    }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type MailableRef<T extends Mailable = any> = string | (abstract new (...args: any[]) => T);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type MailCallback<T extends Mailable = any> = (mailable: T, mailer: string | null) => unknown;

function mailableName(ref: MailableRef): string {
    return typeof ref === 'string' ? ref : (ref as unknown as { phpClass?: string }).phpClass || ref.name;
}

function mailableMatches(m: Mailable, ref: MailableRef): boolean {
    if (typeof ref === 'string') return (m.constructor as typeof Mailable).phpClass === ref || m.constructor.name === ref;
    return m.constructor === ref || ((m.constructor as typeof Mailable).phpClass !== '' && (m.constructor as typeof Mailable).phpClass === (ref as unknown as typeof Mailable).phpClass);
}

export class MailManager {
    protected mailers = new Map<string, Mailer>();
    protected customCreators = new Map<string, TransportFactory>();

    getDefaultDriver(): string {
        return String(config('mail.default', 'log') ?? 'log');
    }

    /** Mail::mailer($name). */
    mailer(name: string | null = null): Mailer {
        const key = name || this.getDefaultDriver();
        let mailer = this.mailers.get(key);
        if (!mailer) {
            mailer = new Mailer(key, this.createTransportFor(key));
            this.mailers.set(key, mailer);
        }
        return mailer;
    }
    driver(name: string | null = null): Mailer {
        return this.mailer(name);
    }

    protected createTransportFor(name: string): Transport {
        const cfg = config<Record<string, unknown> | undefined>(`mail.mailers.${name}`);
        if (!cfg) throw new Error(`Mailer [${name}] is not defined.`);
        return createTransport(name, cfg, this.customCreators, (other) => this.createTransportFor(other));
    }

    /** Mail::extend($transport, $factory): a custom transport name usable in mail.mailers.*.transport. */
    extend(transport: string, factory: TransportFactory): this {
        this.customCreators.set(transport, factory);
        this.mailers.clear();
        return this;
    }

    /** Mail::purge($name): rebuild that mailer on next use. */
    purge(name: string | null = null): void {
        this.mailers.delete(name || this.getDefaultDriver());
    }
    forgetMailers(): this {
        this.mailers.clear();
        return this;
    }

    to(address: AddressInput, name: string | null = null): PendingMail {
        return new PendingMail(this.pendingTarget()).to(address, name);
    }
    cc(address: AddressInput, name: string | null = null): PendingMail {
        return new PendingMail(this.pendingTarget()).cc(address, name);
    }
    bcc(address: AddressInput, name: string | null = null): PendingMail {
        return new PendingMail(this.pendingTarget()).bcc(address, name);
    }
    protected pendingTarget(): Mailer | MailFake {
        return this.mailer();
    }
    send(mailable: Mailable): Promise<unknown> {
        return this.mailer(mailable.mailerName).send(mailable);
    }
    queue(mailable: Mailable): Promise<unknown> {
        return this.mailer(mailable.mailerName).queue(mailable);
    }
    later(delay: number | Date, mailable: Mailable): Promise<unknown> {
        return this.mailer(mailable.mailerName).later(delay, mailable);
    }
    raw(text: string, callback: (message: Message) => unknown): Promise<unknown> {
        return this.mailer().raw(text, callback);
    }

    realManager(): MailManager {
        return this;
    }

    /** Mail::fake(). */
    fake(): MailFake {
        const fake = new MailFake(this.realManager());
        app.instance('mail.manager', fake);
        return fake;
    }

    private notFaked(): never {
        throw new Error('Mail is not faked: call Mail.fake() first.');
    }
    assertSent(_m: MailableRef, _cb?: MailCallback | number | null): void { this.notFaked(); }
    assertSentTimes(_m: MailableRef, _times?: number): void { this.notFaked(); }
    assertNotSent(_m: MailableRef, _cb?: MailCallback | null): void { this.notFaked(); }
    assertNothingSent(): void { this.notFaked(); }
    assertSentCount(_count: number): void { this.notFaked(); }
    assertQueued(_m: MailableRef, _cb?: MailCallback | number | null): void { this.notFaked(); }
    assertQueuedTimes(_m: MailableRef, _times?: number): void { this.notFaked(); }
    assertNotQueued(_m: MailableRef, _cb?: MailCallback | null): void { this.notFaked(); }
    assertNothingQueued(): void { this.notFaked(); }
    assertQueuedCount(_count: number): void { this.notFaked(); }
    assertNothingOutgoing(): void { this.notFaked(); }
    assertOutgoingCount(_count: number): void { this.notFaked(); }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    sent<T extends Mailable = any>(_m: MailableRef<T>, _cb?: MailCallback<T> | null): T[] { return this.notFaked(); }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    queued<T extends Mailable = any>(_m: MailableRef<T>, _cb?: MailCallback<T> | null): T[] { return this.notFaked(); }
    hasSent(_m: MailableRef): boolean { return this.notFaked(); }
    hasQueued(_m: MailableRef): boolean { return this.notFaked(); }
}

interface Recorded {
    mailable: Mailable;
    mailer: string | null;
}

export class MailFake extends MailManager {
    protected sentList: Recorded[] = [];
    protected queuedList: Recorded[] = [];
    protected currentMailer: string | null = null;

    constructor(protected readonly manager: MailManager) {
        super();
    }

    override realManager(): MailManager {
        return this.manager;
    }

    override mailer(name: string | null = null): Mailer {
        // Laravel's MailFake::mailer() returns the fake scoped to that mailer name.
        this.currentMailer = name;
        return this as unknown as Mailer;
    }
    protected override pendingTarget(): MailFake {
        return this;
    }

    override async send(mailable: Mailable): Promise<null> {
        if (shouldQueueMailable(mailable)) {
            await this.queue(mailable);
            return null;
        }
        this.sentList.push({ mailable, mailer: this.currentMailer ?? mailable.mailerName });
        this.currentMailer = null;
        return null;
    }
    override async queue(mailable: Mailable): Promise<null> {
        this.queuedList.push({ mailable, mailer: this.currentMailer ?? mailable.mailerName });
        this.currentMailer = null;
        return null;
    }
    override async later(_delay: number | Date, mailable: Mailable): Promise<null> {
        return this.queue(mailable);
    }
    override async raw(): Promise<null> {
        return null;
    }

    private fail(message: string): never {
        throw new AssertionError({ message });
    }

    override assertSent(m: MailableRef, cb: MailCallback | number | null = null): void {
        if (typeof cb === 'number') return this.assertSentTimes(m, cb);
        if (this.sent(m, cb).length === 0) this.fail(`The expected [${mailableName(m)}] mailable was not sent.`);
    }
    override assertSentTimes(m: MailableRef, times = 1): void {
        const count = this.sent(m).length;
        if (count !== times) this.fail(`The expected [${mailableName(m)}] mailable was sent ${count} times instead of ${times} times.`);
    }
    override assertNotSent(m: MailableRef, cb: MailCallback | null = null): void {
        if (this.sent(m, cb).length > 0) this.fail(`The unexpected [${mailableName(m)}] mailable was sent.`);
    }
    override assertNothingSent(): void {
        if (this.sentList.length > 0) {
            this.fail(`The following mailables were sent unexpectedly: ${[...new Set(this.sentList.map((r) => mailableName(r.mailable.constructor as never)))].join(', ')}`);
        }
    }
    override assertSentCount(count: number): void {
        if (this.sentList.length !== count) this.fail(`The total number of mailables sent was ${this.sentList.length} instead of ${count}.`);
    }
    override assertQueued(m: MailableRef, cb: MailCallback | number | null = null): void {
        if (typeof cb === 'number') return this.assertQueuedTimes(m, cb);
        if (this.queued(m, cb).length === 0) this.fail(`The expected [${mailableName(m)}] mailable was not queued.`);
    }
    override assertQueuedTimes(m: MailableRef, times = 1): void {
        const count = this.queued(m).length;
        if (count !== times) this.fail(`The expected [${mailableName(m)}] mailable was queued ${count} times instead of ${times} times.`);
    }
    override assertNotQueued(m: MailableRef, cb: MailCallback | null = null): void {
        if (this.queued(m, cb).length > 0) this.fail(`The unexpected [${mailableName(m)}] mailable was queued.`);
    }
    override assertNothingQueued(): void {
        if (this.queuedList.length > 0) {
            this.fail(`The following mailables were queued unexpectedly: ${[...new Set(this.queuedList.map((r) => mailableName(r.mailable.constructor as never)))].join(', ')}`);
        }
    }
    override assertQueuedCount(count: number): void {
        if (this.queuedList.length !== count) this.fail(`The total number of mailables queued was ${this.queuedList.length} instead of ${count}.`);
    }
    override assertNothingOutgoing(): void {
        this.assertNothingSent();
        this.assertNothingQueued();
    }
    override assertOutgoingCount(count: number): void {
        const total = this.sentList.length + this.queuedList.length;
        if (total !== count) this.fail(`The total number of outgoing mailables was ${total} instead of ${count}.`);
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    override sent<T extends Mailable = any>(m: MailableRef<T>, cb: MailCallback<T> | null = null): T[] {
        return this.sentList.filter((r) => mailableMatches(r.mailable, m) && (cb ? cb(r.mailable as T, r.mailer) : true)).map((r) => r.mailable as T);
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    override queued<T extends Mailable = any>(m: MailableRef<T>, cb: MailCallback<T> | null = null): T[] {
        return this.queuedList.filter((r) => mailableMatches(r.mailable, m) && (cb ? cb(r.mailable as T, r.mailer) : true)).map((r) => r.mailable as T);
    }
    override hasSent(m: MailableRef): boolean {
        return this.sentList.some((r) => mailableMatches(r.mailable, m));
    }
    override hasQueued(m: MailableRef): boolean {
        return this.queuedList.some((r) => mailableMatches(r.mailable, m));
    }
}

export const Mail = facade<MailManager>('mail.manager', () => new MailManager());

export { Address };
