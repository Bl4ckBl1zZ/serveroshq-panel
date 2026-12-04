/**
 * Mirrors tests/Support/FakeSlack.php.
 *
 * A stand-in for Slack: the Web API methods ServerOS calls (oauth.v2.access,
 * auth.test, conversations.list, chat.postMessage, chat.update, users.info)
 * and the response_url webhooks. It keeps messages by channel and ts,
 * records every call and can fail the next call to a method.
 *
 *   const slack = FakeSlack.install();             // also sets config('services.slack_app')
 *   slack.users.U0SAM0001 = { id: 'U0SAM0001', profile: { email: 'sam@example.com' } };
 *   slack.failNext('chat.postMessage', 'ratelimited');
 *   const [message] = slack.posted();
 *   expect(FakeSlack.actionIds(message)).toContain('approve');
 */
import { type FakeResponse, Http, type Request, parseStr } from '@/server/httpClient';
import { parseUri } from '@/server/httpClient/message';
import { setConfig } from '@/server/laravel/config';
import { strval } from '@/server/laravel/php';
import { type Json, has, isPhpArray, toArray } from './support/phpFakeHelpers';

export interface SlackChannel {
    id: string;
    name: string;
    is_private: boolean;
    is_member: boolean;
}

export interface SlackCall {
    method: string;
    args: Record<string, Json>;
}

export interface SlackResponseUrlCall {
    url: string;
    body: Json;
}

/** Laravel `Str::after($subject, $search)->before('?')`. */
function afterBefore(subject: string, after: string, before: string): string {
    const a = subject.indexOf(after);
    const rest = a === -1 ? subject : subject.slice(a + after.length);
    const b = rest.indexOf(before);

    return b === -1 ? rest : rest.slice(0, b);
}

export class FakeSlack {
    static readonly TOKEN = 'fake-slack-bot-token-for-tests';

    static readonly CODE = 'fake-slack-oauth-code';

    static readonly TEAM = 'T0FAKE001';

    static readonly SECRET = 'fake-slack-signing-secret';

    channels: SlackChannel[] = [
        { id: 'C0ALERTS1', name: 'ops', is_private: false, is_member: true },
        { id: 'C0DEPLOY1', name: 'deploys', is_private: false, is_member: true },
        { id: 'C0RANDOM1', name: 'random', is_private: false, is_member: false },
        { id: 'G0PRIVATE', name: 'oncall', is_private: true, is_member: true },
    ];

    /** Slack users by id */
    users: Record<string, Record<string, Json>> = {};

    /** the messages in each channel, by ts */
    messages: Record<string, Record<string, Record<string, Json>>> = {};

    calls: SlackCall[] = [];

    /** what went to response_urls */
    responses: SlackResponseUrlCall[] = [];

    private failures: Record<string, string[]> = {};

    private ts = 1764200000;

    static install(strict = true): FakeSlack {
        const fake = new FakeSlack();
        if (strict) {
            Http.preventStrayRequests();
        }
        setConfig({ 'services.slack_app': { client_id: 'fake-client-id', client_secret: 'fake-client-secret', signing_secret: FakeSlack.SECRET } });
        Http.fake({
            'slack.com/api/*': (request: Request) => fake.handle(request),
            'hooks.slack.com/*': (request: Request) => {
                fake.responses.push({ url: request.url(), body: toArray(request.data()) });

                return Http.response('ok');
            },
        });

        return fake;
    }

    failNext(method: string, error: string): this {
        (this.failures[method] ??= []).push(error);

        return this;
    }

    /** the methods called, in order */
    methods(): string[] {
        return this.calls.map((c) => c.method);
    }

    posted(method = 'chat.postMessage'): Record<string, Json>[] {
        return this.calls.filter((c) => c.method === method).map((c) => c.args);
    }

    /** every action_id on a message's buttons */
    static actionIds(message: Record<string, Json>): string[] {
        const ids: string[] = [];
        for (const block of Object.values(toArray(message.blocks ?? []) as Json)) {
            for (const element of Object.values(toArray((block as Json)?.elements ?? []) as Json)) {
                if (isPhpArray(element) && has(element, 'action_id')) {
                    ids.push(strval(element.action_id));
                }
            }
        }

        return ids;
    }

    /** a button on a message, by its action_id */
    static button(message: Record<string, Json>, actionId: string): Record<string, Json> | null {
        for (const block of Object.values(toArray(message.blocks ?? []) as Json)) {
            for (const element of Object.values(toArray((block as Json)?.elements ?? []) as Json)) {
                if (isPhpArray(element) && (element.action_id ?? null) === actionId) {
                    return element;
                }
            }
        }

        return null;
    }

    /** All the text in a message's blocks. */
    static text(message: Record<string, Json>): string {
        const out: string[] = [];
        // array_walk_recursive: descend into arrays, look at leaves only; list keys are ints, never 'text'.
        const walk = (value: Json): void => {
            const entries: [string | number, Json][] = Array.isArray(value) ? value.map((v, i) => [i, v]) : Object.entries(value);
            for (const [key, item] of entries) {
                if (isPhpArray(item)) {
                    walk(item);
                } else if (key === 'text' && typeof item === 'string') {
                    out.push(item);
                }
            }
        };
        walk(message);

        return out.join('\n');
    }

    handle(request: Request): FakeResponse {
        const method = afterBefore(request.url(), '/api/', '?');
        let args: Record<string, Json> = toArray(request.data());
        if (request.method() === 'GET') {
            args = parseStr(parseUri(request.url()).query);
        }
        this.calls.push({ method, args });

        if ((this.failures[method] ?? []).length > 0) {
            return Http.response({ ok: false, error: this.failures[method].shift() });
        }
        if (method === 'oauth.v2.access') {
            const basic = 'Basic ' + Buffer.from('fake-client-id:fake-client-secret').toString('base64');
            if ((request.header('Authorization')[0] ?? null) !== basic) {
                return Http.response({ ok: false, error: 'invalid_client_id' });
            }
            if ((args.code ?? null) !== FakeSlack.CODE) {
                return Http.response({ ok: false, error: 'invalid_code' });
            }

            return Http.response({
                ok: true,
                access_token: FakeSlack.TOKEN,
                token_type: 'bot',
                scope: 'chat:write,commands,channels:read,groups:read,users:read,users:read.email',
                bot_user_id: 'U0BOT0001',
                app_id: 'A0FAKEAPP',
                team: { name: 'Acme Slack', id: FakeSlack.TEAM },
                enterprise: null,
                authed_user: { id: 'U0SAM0001' },
            });
        }
        if ((request.header('Authorization')[0] ?? null) !== 'Bearer ' + FakeSlack.TOKEN) {
            return Http.response({ ok: false, error: 'invalid_auth' });
        }

        return Http.response(this.dispatch(method, args));
    }

    private dispatch(method: string, args: Record<string, Json>): Record<string, Json> {
        switch (method) {
            case 'auth.test':
                return { ok: true, url: 'https://acme-fake.slack.com/', team: 'Acme Slack', user: 'serveros', team_id: FakeSlack.TEAM, user_id: 'U0BOT0001', bot_id: 'B0BOT0001' };
            case 'conversations.list':
                return { ok: true, channels: this.channels, response_metadata: { next_cursor: '' } };
            case 'users.info':
                return has(this.users, args.user ?? '') ? { ok: true, user: this.users[args.user] } : { ok: false, error: 'user_not_found' };
            case 'chat.postMessage':
                return this.post(args);
            case 'chat.update':
                return this.update(args);
            default:
                return { ok: false, error: 'unknown_method' };
        }
    }

    private post(args: Record<string, Json>): Record<string, Json> {
        const channel = strval(args.channel ?? '');
        const known = this.channels.find((c) => c.id === channel);
        if (known === undefined) {
            return { ok: false, error: 'channel_not_found' };
        }
        if (!known.is_member) {
            return { ok: false, error: 'not_in_channel' };
        }
        const ts = this.ts++ + '.000100';
        (this.messages[channel] ??= {})[ts] = args;

        return { ok: true, channel, ts, message: { text: args.text ?? '' } };
    }

    private update(args: Record<string, Json>): Record<string, Json> {
        const channel = strval(args.channel ?? '');
        const ts = strval(args.ts ?? '');
        if (!has(this.messages[channel], ts)) {
            return { ok: false, error: 'message_not_found' };
        }
        this.messages[channel][ts] = { ...this.messages[channel][ts], ...args };

        return { ok: true, channel, ts };
    }
}
