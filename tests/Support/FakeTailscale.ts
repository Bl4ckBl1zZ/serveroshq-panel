/**
 * Mirrors tests/Support/FakeTailscale.php.
 *
 * A small stand-in for the Tailscale API v2, so tests never call the real
 * one. It keeps devices and auth keys, takes an access token or an OAuth
 * client, records every call and can fail the next calls to a path.
 *
 *   const tailscale = FakeTailscale.install();
 *   tailscale.device('web-1', '100.64.0.10');
 *   // ... the app creates an auth key ...
 *   const nodeId = tailscale.joinWith(tailscale.lastKey()!.key, 'web-2');
 *   tailscale.failNext('POST', 'tailnet/-/keys', 500);
 *   expect(tailscale.writes()).toEqual(['POST tailnet/-/keys']);
 *
 * joinWith() throws a plain Error where PHP throws a RuntimeException (same message).
 */
import { type FakeResponse, Http, type Request } from '@/server/httpClient';
import { parseUri } from '@/server/httpClient/message';
import { now } from '@/server/laravel/clock';
import { boolval, intval, strval, trim } from '@/server/laravel/php';
import { type Json, arrayValues, explode, isEmptyArray, isPhpArray, toArray, urldecode, zeroPad } from './support/phpFakeHelpers';

export interface TailscaleKey {
    id: string;
    key: string;
    tags: string[];
    reusable: boolean;
    preauthorized: boolean;
    ephemeral: boolean;
    expirySeconds: number;
    description: string;
    deleted: boolean;
}

export interface TailscaleCall {
    method: string;
    path: string;
    body: Json;
    query: Record<string, string>;
    auth: string;
}

export class FakeTailscale {
    static readonly TOKEN = 'fake-tailscale-token-for-tests';

    static readonly CLIENT_ID = 'fake-client-id';

    static readonly CLIENT_SECRET = 'fake-tailscale-client-secret-for-tests';

    private static readonly OAUTH_ACCESS = 'fake-tailscale-oauth-access-for-tests';

    tailnet = 'acme.example';

    dns = 'tail1234.ts.net';

    /** tags the tailnet's access controls let keys have */
    allowedTags: string[] = ['tag:serveros', 'tag:web'];

    /** by nodeId */
    devices: Record<string, Record<string, Json>> = {};

    keys: Record<string, TailscaleKey> = {};

    calls: TailscaleCall[] = [];

    private failures: Record<string, { status: number; body: Json }[]> = {};

    private next = 1;

    static install(strict = true): FakeTailscale {
        const fake = new FakeTailscale();
        if (strict) {
            Http.preventStrayRequests();
        }
        Http.fake({ 'api.tailscale.com/*': (request: Request) => fake.handle(request) });

        return fake;
    }

    /** A device already on the tailnet. */
    device(hostname: string, address: string, extra: Record<string, Json> = {}): string {
        const id = 'n' + zeroPad(this.next++, 6) + 'CNTRL';
        this.devices[id] = {
            id: String(1000 + this.next),
            nodeId: id,
            name: hostname + '.' + this.dns,
            hostname,
            addresses: [address, 'fd7a:115c:a1e0::' + this.next.toString(16)],
            os: 'linux',
            clientVersion: '1.90.0',
            authorized: true,
            isExternal: false,
            tags: [],
            created: now().subDays(3).toIso8601ZuluString(),
            lastSeen: now().toIso8601ZuluString(),
            connectedToControl: true,
            clientConnectivity: { endpoints: [] },
            ...extra,
        };

        return id;
    }

    /** What the machine does with the key it was given: it turns up as a new device. */
    joinWith(key: string, hostname: string, address = '100.101.102.103'): string {
        const found = Object.values(this.keys).find((k) => k.key === key && !k.deleted);
        if (found === undefined) {
            throw new Error('No such key, or it was revoked.');
        }

        return this.device(hostname, address, { tags: found.tags, created: now().toIso8601ZuluString() });
    }

    lastKey(): TailscaleKey | null {
        const keys = Object.values(this.keys);

        return keys.length === 0 ? null : keys[keys.length - 1];
    }

    failNext(method: string, path: string, status: number, body: Json = []): this {
        (this.failures[method.toUpperCase() + ' ' + path] ??= []).push({ status, body });

        return this;
    }

    called(method: string | null = null): string[] {
        return this.calls.filter((call) => method === null || call.method === method).map((call) => call.method + ' ' + call.path);
    }

    writes(): string[] {
        return this.called().filter((call) => !call.startsWith('GET '));
    }

    bodyOf(method: string, path: string): Json | null {
        for (const call of [...this.calls].reverse()) {
            if (call.method === method && call.path === path) {
                return call.body;
            }
        }

        return null;
    }

    handle(request: Request): FakeResponse {
        const url = parseUri(request.url());
        const path = trim(url.path.slice('/api/v2'.length), '/');
        const query: Record<string, string> = {};
        for (const pair of url.query.split('&').filter((p) => p !== '' && p !== '0')) {
            const [key, value = ''] = explode('=', pair, 2);
            query[urldecode(key)] = urldecode(value);
        }
        const method = request.method().toUpperCase();
        const data = request.data();
        const body = isPhpArray(data) ? data : [];
        const auth = strval(request.header('Authorization')[0] ?? '');
        this.calls.push({ method, path, body, query, auth });

        const key = method + ' ' + path;
        const failure = (this.failures[key] ?? []).length > 0 ? this.failures[key].shift() : undefined;
        if (failure !== undefined) {
            return Http.response(isEmptyArray(failure.body) ? { message: 'internal error' } : failure.body, failure.status);
        }

        if (method === 'POST' && path === 'oauth/token') {
            return (body.client_secret ?? null) === FakeTailscale.CLIENT_SECRET && (body.client_id ?? null) === FakeTailscale.CLIENT_ID
                ? Http.response({ access_token: FakeTailscale.OAUTH_ACCESS, token_type: 'Bearer', expires_in: 3600, scope: 'devices:core auth_keys' })
                : Http.response({ error: 'invalid_client' }, 401);
        }
        if (!['Bearer ' + FakeTailscale.TOKEN, 'Bearer ' + FakeTailscale.OAUTH_ACCESS].includes(auth)) {
            return Http.response({ message: 'API token invalid' }, 401);
        }

        return this.route(method, path.split('/'), body);
    }

    private route(method: string, parts: string[], body: Json): FakeResponse {
        if (parts[0] === 'tailnet' && !['-', this.tailnet].includes(urldecode(parts[1] ?? ''))) {
            return Http.response({ message: 'tailnet not found' }, 404);
        }

        if (method === 'GET' && parts[0] === 'tailnet' && (parts[2] ?? null) === 'devices') return Http.response({ devices: Object.values(this.devices) });
        if (method === 'POST' && parts[0] === 'tailnet' && (parts[2] ?? null) === 'keys' && parts.length === 3) return this.createKey(body);
        if (method === 'DELETE' && parts[0] === 'tailnet' && (parts[2] ?? null) === 'keys' && parts[3] !== undefined) return this.deleteKey(urldecode(parts[3]));
        if (method === 'DELETE' && parts[0] === 'device' && parts[1] !== undefined) return this.deleteDevice(urldecode(parts[1]));

        return Http.response({ message: 'not found' }, 404);
    }

    private createKey(body: Json): FakeResponse {
        const create = toArray(body.capabilities?.devices?.create ?? []);
        const tags: string[] = arrayValues(toArray(create.tags ?? []));
        const bad = tags.filter((tag) => !this.allowedTags.includes(tag));
        if (bad.length > 0) {
            return Http.response({ message: 'requested tags [' + bad.join(', ') + '] are invalid or not permitted' }, 400);
        }
        const n = this.next++;
        const id = 'k' + zeroPad(n, 6) + 'CNTRL';
        this.keys[id] = {
            id,
            key: 'fake-tailscale-auth-key-' + n,
            tags,
            reusable: boolval(create.reusable ?? false),
            preauthorized: boolval(create.preauthorized ?? false),
            ephemeral: boolval(create.ephemeral ?? false),
            expirySeconds: intval(body.expirySeconds ?? 0),
            description: strval(body.description ?? ''),
            deleted: false,
        };

        return Http.response({
            id,
            key: this.keys[id].key,
            created: now().toIso8601ZuluString(),
            expires: now()
                .addSeconds(intval(body.expirySeconds ?? 0))
                .toIso8601ZuluString(),
            capabilities: body.capabilities ?? [],
        });
    }

    private deleteKey(id: string): FakeResponse {
        if (!Object.hasOwn(this.keys, id) || this.keys[id].deleted) {
            return Http.response({ message: 'not found' }, 404);
        }
        this.keys[id].deleted = true;

        return Http.response('', 200);
    }

    private deleteDevice(id: string): FakeResponse {
        const found = Object.values(this.devices).find((d) => d.nodeId === id || d.id === id);
        if (found === undefined) {
            return Http.response({ message: 'not found' }, 404);
        }
        delete this.devices[found.nodeId];

        return Http.response('', 200);
    }
}
