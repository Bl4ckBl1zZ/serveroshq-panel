/**
 * Mirrors tests/Support/FakeDiscord.php.
 *
 * A stand-in for Discord's HTTP API and the panel's Discord app: a server
 * with its channels, the app's commands there, the messages the bot posted
 * and edited, the OAuth2 code exchange, every call recorded, and failures on
 * demand. keys() makes the app's Ed25519 key pair, sign() signs a request.
 *
 *   const discord = FakeDiscord.install();
 *   const headers = discord.sign(body);          // X-Signature-Ed25519, X-Signature-Timestamp
 *   discord.failNext(`POST channels/${FakeDiscord.ALERTS}/messages`, 403, { message: 'Missing Access', code: 50001 });
 *   expect(discord.called('POST', '#^channels/\\d+/messages$#')).toHaveLength(1);
 *
 * `secretKey` is the libsodium-style 64-byte secret key (seed + public key) as a Buffer
 * (PHP keeps it as a binary string). `called()` takes a PHP delimited pattern string
 * ('#...#') or a RegExp.
 */
import { createPrivateKey, generateKeyPairSync, sign as edSign } from 'node:crypto';
import { type FakeResponse, Http, type Request } from '@/server/httpClient';
import { time } from '@/server/laravel/clock';
import { config, setConfig } from '@/server/laravel/config';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

export interface DiscordCall {
    method: string;
    path: string;
    body: Json;
}

/** A PHP pattern like '#^oauth2/token/revoke$#' (or a RegExp) as a RegExp. */
function phpRegex(pattern: string | RegExp): RegExp {
    if (pattern instanceof RegExp) return pattern;
    const delimiter = pattern[0];
    const end = pattern.lastIndexOf(delimiter);
    const flags = pattern.slice(end + 1).replace(/[^imsu]/g, '');
    return new RegExp(pattern.slice(1, end), flags);
}

function isEmpty(value: unknown): boolean {
    if (Array.isArray(value)) return value.length === 0;
    return value !== null && typeof value === 'object' && Object.keys(value).length === 0;
}

/** PHP `(array) $value`. */
function toArray(value: unknown): Json {
    if (value === null || value === undefined) return [];
    if (typeof value === 'object') return value;
    return [value];
}

export class FakeDiscord {
    static readonly APP = '1100000000000000001';

    static readonly BOT_TOKEN = 'fake-discord-bot-token-for-tests';

    static readonly SECRET = 'fake-discord-client-secret-for-tests';

    static readonly GUILD = '1200000000000000001';

    static readonly CODE = 'fake-oauth-code';

    static readonly ALERTS = '1300000000000000001';

    static readonly DEPLOYS = '1300000000000000002';

    secretKey: Buffer = Buffer.alloc(0);

    publicKey = '';

    calls: DiscordCall[] = [];

    /** by guild */
    commands: Record<string, Json[]> = {};

    messages: Record<string, { channel: string; body: Json }> = {};

    inGuild = true;

    private failures: Record<string, { status: number; body: Json }[]> = {};

    private next = 1400000000000000001n;

    static install(): FakeDiscord {
        const fake = new FakeDiscord();
        const { publicKey, privateKey } = generateKeyPairSync('ed25519');
        const pub = Buffer.from(publicKey.export({ format: 'jwk' }).x as string, 'base64url');
        const seed = Buffer.from(privateKey.export({ format: 'jwk' }).d as string, 'base64url');
        fake.secretKey = Buffer.concat([seed, pub]);
        fake.publicKey = pub.toString('hex');

        setConfig({
            'services.discord': {
                ...toArray(config('services.discord')),
                application_id: FakeDiscord.APP,
                public_key: fake.publicKey,
                bot_token: FakeDiscord.BOT_TOKEN,
                client_secret: FakeDiscord.SECRET,
            },
        });
        Http.preventStrayRequests();
        Http.fake({ 'discord.com/api/*': (request: Request) => fake.handle(request) });

        return fake;
    }

    /** The headers Discord signs an interaction with. */
    sign(body: string, timestamp: string | null = null): Record<string, string> {
        timestamp ??= String(time());
        const seed = this.secretKey.subarray(0, 32);
        const pub = this.secretKey.subarray(32, 64);
        const key = createPrivateKey({ key: { kty: 'OKP', crv: 'Ed25519', d: seed.toString('base64url'), x: pub.toString('base64url') }, format: 'jwk' });

        return {
            'X-Signature-Ed25519': edSign(null, Buffer.from(timestamp + body, 'utf8'), key).toString('hex'),
            'X-Signature-Timestamp': timestamp,
        };
    }

    failNext(key: string, status: number, body: Json = []): this {
        (this.failures[key] ??= []).push({ status, body });

        return this;
    }

    called(method: string, pattern: string | RegExp): DiscordCall[] {
        const re = phpRegex(pattern);

        return this.calls.filter((c) => c.method === method && re.test(c.path));
    }

    handle(request: Request): FakeResponse {
        let path = request.url().replace(/^https:\/\/discord\.com\/api\/v10\//, '');
        path = path.replace(/^\?+/, '').split('?')[0];
        const method = request.method();
        let body: Json = null;
        try {
            body = JSON.parse(request.body());
        } catch {
            body = null;
        }
        body ??= request.data();
        this.calls.push({ method, path, body });

        if (path.startsWith('oauth2/')) {
            return this.oauth(path, request);
        }
        if (path.startsWith('webhooks/' + FakeDiscord.APP + '/')) {
            return Http.response({ id: '1', content: body?.content ?? '' });
        }
        if ((request.header('Authorization')[0] ?? null) !== 'Bot ' + FakeDiscord.BOT_TOKEN) {
            return Http.response({ message: '401: Unauthorized', code: 0 }, 401);
        }
        const key = method + ' ' + path;
        if ((this.failures[key] ?? []).length > 0) {
            const failure = this.failures[key].shift() as { status: number; body: Json };

            return Http.response(isEmpty(failure.body) ? [] : failure.body, failure.status);
        }

        if (!this.inGuild && path.includes('guilds/' + FakeDiscord.GUILD) && method !== 'PUT') {
            return Http.response({ message: 'Unknown Guild', code: 10004 }, 404);
        }

        let m: RegExpExecArray | null;
        if (method === 'GET' && path === 'guilds/' + FakeDiscord.GUILD) {
            return Http.response({ id: FakeDiscord.GUILD, name: 'Acme ops', system_channel_id: FakeDiscord.ALERTS });
        }
        if (method === 'GET' && path === 'guilds/' + FakeDiscord.GUILD + '/channels') {
            return Http.response([
                { id: '1300000000000000009', type: 4, name: 'Text channels', position: 0 },
                { id: FakeDiscord.DEPLOYS, type: 0, name: 'deploys', position: 2 },
                { id: FakeDiscord.ALERTS, type: 0, name: 'alerts', position: 1 },
                { id: '1300000000000000003', type: 2, name: 'Voice', position: 3 },
            ]);
        }
        if (method === 'PUT' && path === 'applications/' + FakeDiscord.APP + '/guilds/' + FakeDiscord.GUILD + '/commands') {
            return this.registered(toArray(body));
        }
        if (method === 'DELETE' && path === 'users/@me/guilds/' + FakeDiscord.GUILD) {
            return Http.response(null, 204);
        }
        if (method === 'POST' && (m = /^channels\/(\d+)\/messages$/.exec(path)) !== null) {
            return this.post(m[1], toArray(body));
        }
        if (method === 'PATCH' && (m = /^channels\/(\d+)\/messages\/(\d+)$/.exec(path)) !== null) {
            return this.edit(m[1], m[2], toArray(body));
        }

        return Http.response({ message: '404: Not Found', code: 0 }, 404);
    }

    private oauth(path: string, request: Request): FakeResponse {
        if (path === 'oauth2/token/revoke') {
            return Http.response([]);
        }
        const auth = request.header('Authorization')[0] ?? '';
        const data = request.data() ?? {};
        if (
            auth !== 'Basic ' + Buffer.from(FakeDiscord.APP + ':' + FakeDiscord.SECRET).toString('base64') ||
            (data.code ?? null) !== FakeDiscord.CODE ||
            (data.grant_type ?? null) !== 'authorization_code'
        ) {
            return Http.response({ error: 'invalid_grant' }, 400);
        }

        return Http.response({
            token_type: 'Bearer',
            access_token: 'fake-oauth-access-token',
            scope: 'bot applications.commands',
            expires_in: 604800,
            refresh_token: 'fake-oauth-refresh-token',
            guild: { id: FakeDiscord.GUILD, name: 'Acme ops', owner_id: '1' },
        });
    }

    private registered(commands: Json): FakeResponse {
        const list: Json[] = Array.isArray(commands) ? commands : Object.values(commands);
        this.commands[FakeDiscord.GUILD] = [...list];

        return Http.response(
            list.map((c, i) => ({
                ...toArray(c),
                id: String(1500000000000000000n + BigInt(i)),
                application_id: FakeDiscord.APP,
                guild_id: FakeDiscord.GUILD,
            })),
        );
    }

    private post(channel: string, body: Json): FakeResponse {
        const id = String(this.next++);
        this.messages[id] = { channel, body };

        return Http.response({ id, channel_id: channel, ...body });
    }

    private edit(channel: string, id: string, body: Json): FakeResponse {
        if (!Object.hasOwn(this.messages, id)) {
            return Http.response({ message: 'Unknown Message', code: 10008 }, 404);
        }
        this.messages[id] = { channel, body };

        return Http.response({ id, channel_id: channel, ...body });
    }
}
