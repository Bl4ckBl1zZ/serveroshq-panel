/**
 * Mirrors tests/Support/FakeNetbird.php.
 *
 * A small stand-in for NetBird's API (/api, Authorization: Token), so tests never call a
 * real management server. It keeps peers, records every call and can fail the next call to
 * a path.
 *
 *   const netbird = FakeNetbird.install();
 *   netbird.device('web-1', '100.64.0.9');
 *   netbird.failNext('GET', 'peers', 302, [], { Location: 'https://elsewhere.example/api/peers' });
 */
import { type FakeResponse, Http, type Request } from '@/server/httpClient';
import { parseUri } from '@/server/httpClient/message';
import { now } from '@/server/laravel/clock';
import { strval, trim } from '@/server/laravel/php';
import { type Json, explode, isEmptyArray, isPhpArray, urldecode, zeroPad } from './support/phpFakeHelpers';

export interface NetbirdCall {
    method: string;
    host: string;
    path: string;
    body: Json;
    query: Record<string, string>;
    auth: string;
}

export class FakeNetbird {
    static readonly TOKEN = 'fake-netbird-token-for-tests';

    /** by id */
    peers: Record<string, Record<string, Json>> = {};

    calls: NetbirdCall[] = [];

    private failures: Record<string, { status: number; body: Json; headers: Record<string, string> }[]> = {};

    private next = 1;

    static install(hosts: string[] = ['api.netbird.io', 'netbird.example.com', '10.0.0.5'], strict = true): FakeNetbird {
        const fake = new FakeNetbird();
        if (strict) {
            Http.preventStrayRequests();
        }
        const routes: Record<string, (request: Request) => FakeResponse> = {};
        for (const host of hosts) {
            routes[`${host}/api/*`] = (request: Request) => fake.handle(request);
        }
        Http.fake(routes);

        return fake;
    }

    /** A peer already on the account. */
    device(hostname: string, ip: string, extra: Record<string, Json> = {}): string {
        const id = 'p' + zeroPad(this.next++, 6);
        this.peers[id] = {
            id,
            name: hostname,
            hostname,
            ip,
            ipv6: 'fd00:4e42:ab12::' + this.next,
            dns_label: hostname + '.netbird.cloud',
            os: 'Linux',
            version: '0.50.0',
            groups: [],
            connection_ip: '203.0.113.9',
            connected: true,
            last_seen: now().toIso8601ZuluString(),
            created_at: now().subDays(3).toIso8601ZuluString(),
            ...extra,
        };

        return id;
    }

    /** A string body answers with that raw body (an HTML login page, say). */
    failNext(method: string, path: string, status: number, body: Json = [], headers: Record<string, string> = {}): this {
        (this.failures[method.toUpperCase() + ' ' + path] ??= []).push({ status, body, headers });

        return this;
    }

    called(method: string | null = null): string[] {
        return this.calls.filter((call) => method === null || call.method === method).map((call) => call.method + ' ' + call.path);
    }

    handle(request: Request): FakeResponse {
        const url = parseUri(request.url());
        const path = trim(url.path.slice('/api'.length), '/');
        const query: Record<string, string> = {};
        for (const pair of url.query.split('&').filter((p) => p !== '' && p !== '0')) {
            const [key, value = ''] = explode('=', pair, 2);
            query[urldecode(key)] = urldecode(value);
        }
        const method = request.method().toUpperCase();
        const data = request.data();
        const body = isPhpArray(data) ? data : [];
        const auth = strval(request.header('Authorization')[0] ?? '');
        this.calls.push({ method, host: url.host, path, body, query, auth });

        const key = method + ' ' + path;
        const failure = (this.failures[key] ?? []).length > 0 ? this.failures[key].shift() : undefined;
        if (failure !== undefined) {
            return Http.response(isEmptyArray(failure.body) ? { message: 'internal error' } : failure.body, failure.status, failure.headers);
        }

        if (auth !== 'Token ' + FakeNetbird.TOKEN) {
            return Http.response({ message: 'invalid token' }, 401);
        }

        return this.route(method, path.split('/'));
    }

    private route(method: string, parts: string[]): FakeResponse {
        if (method === 'GET' && parts[0] === 'peers' && parts.length === 1) return Http.response(Object.values(this.peers));

        return Http.response({ message: 'not found' }, 404);
    }
}
