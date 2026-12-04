/**
 * Mirrors tests/Support/FakeTelegram.php.
 *
 * A stand-in for the Telegram Bot API: one bot, its webhook and commands,
 * the messages it sent and edited, every call recorded, and failures on
 * demand.
 *
 *   const telegram = FakeTelegram.install();
 *   telegram.failNext('sendMessage', 403, 'Forbidden: bot was blocked by the user');
 *   expect(telegram.sent('sendMessage')[0].text).toContain('Down');
 */
import { type FakeResponse, Http, type Request } from '@/server/httpClient';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

/** PHP `(array) $value`. */
function toArray(value: unknown): Json {
    if (value === null || value === undefined) return [];
    if (typeof value === 'object') return value;
    return [value];
}

/** PHP `(int) $value`. */
function toInt(value: unknown): number {
    if (typeof value === 'number') return Math.trunc(value);
    if (typeof value === 'boolean') return value ? 1 : 0;
    const n = parseInt(String(value ?? '').trim(), 10);
    return Number.isNaN(n) ? 0 : n;
}

export class FakeTelegram {
    static readonly TOKEN = '123456789:fake-telegram-token-for-tests-only';

    static readonly USERNAME = 'acme_alerts_bot';

    calls: { method: string; body: Json }[] = [];

    webhook: Json | null = null;

    commands: Json[] = [];

    messages: Record<number, Json> = {};

    private failures: Record<string, { status: number; description: string }[]> = {};

    private next = 100;

    static install(): FakeTelegram {
        const fake = new FakeTelegram();
        Http.preventStrayRequests();
        Http.fake({ 'api.telegram.org/*': (request: Request) => fake.handle(request) });

        return fake;
    }

    failNext(method: string, status: number, description: string): this {
        (this.failures[method] ??= []).push({ status, description });

        return this;
    }

    sent(method: string): Json[] {
        return this.calls.filter((c) => c.method === method).map((c) => c.body);
    }

    methods(): string[] {
        return this.calls.map((c) => c.method);
    }

    handle(request: Request): FakeResponse {
        const m = /^https:\/\/api\.telegram\.org\/bot([^/]+)\/([A-Za-z]+)$/.exec(request.url());
        if (m === null) {
            return Http.response({ ok: false, error_code: 404, description: 'Not Found' }, 404);
        }
        const [, token, method] = m;
        const body = toArray(request.data());
        this.calls.push({ method, body });

        if (token !== FakeTelegram.TOKEN) {
            return Http.response({ ok: false, error_code: 401, description: 'Unauthorized' }, 401);
        }
        if ((this.failures[method] ?? []).length > 0) {
            const failure = this.failures[method].shift() as { status: number; description: string };

            return Http.response({ ok: false, error_code: failure.status, description: failure.description }, failure.status);
        }

        switch (method) {
            case 'getMe':
                return FakeTelegram.ok({ id: 123456789, is_bot: true, first_name: 'Acme alerts', username: FakeTelegram.USERNAME });
            case 'setWebhook':
                return FakeTelegram.ok(true, () => (this.webhook = body));
            case 'deleteWebhook':
                return FakeTelegram.ok(true, () => (this.webhook = null));
            case 'setMyCommands':
                return FakeTelegram.ok(true, () => (this.commands = toArray(body.commands ?? [])));
            case 'sendMessage':
                return this.send(body);
            case 'editMessageText':
                return this.edit(body);
            case 'answerCallbackQuery':
                return FakeTelegram.ok(true);
            default:
                return Http.response({ ok: false, error_code: 404, description: 'Not Found: method not found' }, 404);
        }
    }

    private send(body: Json): FakeResponse {
        const id = this.next++;
        this.messages[id] = { chat_id: body.chat_id ?? null, text: body.text ?? '', reply_markup: body.reply_markup ?? null };

        return FakeTelegram.ok({ message_id: id, chat: { id: body.chat_id ?? null }, text: body.text ?? '' });
    }

    private edit(body: Json): FakeResponse {
        const id = toInt(body.message_id ?? 0);
        if (this.messages[id] === undefined || this.messages[id] === null) {
            return Http.response({ ok: false, error_code: 400, description: 'Bad Request: message to edit not found' }, 400);
        }
        this.messages[id] = { chat_id: body.chat_id ?? null, text: body.text ?? '', reply_markup: body.reply_markup ?? null };

        return FakeTelegram.ok({ message_id: id, text: body.text ?? '' });
    }

    private static ok(result: unknown, then: (() => unknown) | null = null): FakeResponse {
        if (then !== null) {
            then();
        }

        return Http.response({ ok: true, result });
    }
}
