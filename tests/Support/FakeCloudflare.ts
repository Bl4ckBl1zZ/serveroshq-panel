/**
 * Mirrors tests/Support/FakeCloudflare.php.
 *
 * A small stand-in for the Cloudflare API v4, so tests never call the real
 * one. It keeps zones and DNS records, records every call and purge, and
 * can be told to fail the next calls to a path.
 *
 *   const cloudflare = FakeCloudflare.install();
 *   const zone = cloudflare.zone('example.com');
 *   cloudflare.record('example.com', 'A', 'app.example.com', '203.0.113.10');
 *   cloudflare.failNext('POST', `zones/${zone}/dns_records`, 400, FakeCloudflare.error(81057, 'Record already exists.'));
 *   expect(cloudflare.writes()).toEqual([`POST zones/${zone}/dns_records`]);
 *
 * handle() is public and synchronous, so FakeR2 can hand Cloudflare API calls to it.
 */
import { type FakeResponse, Http, type Request } from '@/server/httpClient';
import { parseUri } from '@/server/httpClient/message';
import { md5 } from '@/server/laravel/hmac';
import { boolval, intval, trim } from '@/server/laravel/php';
import { type Json, arraySlice, arrayValues, explode, isEmptyArray, isPhpArray, toArray, urldecode, zeroPad } from './support/phpFakeHelpers';

export interface CloudflareZone {
    id: string;
    name: string;
    status: string;
    account: { id: string; name: string };
}

export interface CloudflareRecord {
    id: string;
    type: Json;
    name: Json;
    content: Json;
    proxied: Json;
    ttl: Json;
    comment: Json;
    [key: string]: Json;
}

export interface CloudflareCall {
    method: string;
    path: string;
    body: Json;
    query: Record<string, string>;
}

export interface CloudflarePurge {
    zone: string;
    hosts: Json[];
}

export class FakeCloudflare {
    static readonly TOKEN = 'cf-test-token-0123456789abcdefghijklmnopqrstuv';

    tokenStatus = 'active';

    account = 'Acme';

    loadBalancingEnabled = true;

    zones: Record<string, CloudflareZone> = {};

    /** by zone id, then record id */
    records: Record<string, Record<string, CloudflareRecord>> = {};

    lbMonitors: Record<string, Json> = {};

    lbPools: Record<string, Json> = {};

    /** by zone id, then lb id */
    loadBalancers: Record<string, Record<string, Json>> = {};

    purges: CloudflarePurge[] = [];

    calls: CloudflareCall[] = [];

    private failures: Record<string, { status: number; body: Json }[]> = {};

    private nextRecord = 1;

    static install(strict = true): FakeCloudflare {
        const fake = new FakeCloudflare();
        if (strict) {
            Http.preventStrayRequests();
        }
        Http.fake({ 'api.cloudflare.com/*': (request: Request) => fake.handle(request) });

        return fake;
    }

    zone(name: string, status = 'active'): string {
        const id = md5(name).slice(0, 32);
        this.zones[id] = { id, name, status, account: { id: 'acc1', name: this.account } };
        this.records[id] ??= {};

        return id;
    }

    record(zone: string, type: string, name: string, content: string, proxied = false): string {
        const zoneId = this.zoneId(zone);
        const id = 'rec' + zeroPad(this.nextRecord++, 6);
        this.records[zoneId][id] = { id, type, name, content, proxied, ttl: 1, comment: null };

        return id;
    }

    recordsNamed(name: string): CloudflareRecord[] {
        const out: CloudflareRecord[] = [];
        for (const records of Object.values(this.records)) {
            for (const record of Object.values(records)) {
                if (record.name === name) {
                    out.push(record);
                }
            }
        }

        return out;
    }

    failNext(method: string, path: string, status: number, body: Json = []): this {
        (this.failures[method.toUpperCase() + ' ' + path] ??= []).push({ status, body });

        return this;
    }

    called(method: string | null = null): string[] {
        return this.calls.filter((call) => method === null || call.method === method).map((call) => call.method + ' ' + call.path);
    }

    /** writes: anything but GET */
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

    zoneId(name: string): string {
        for (const [id, zone] of Object.entries(this.zones)) {
            if (zone.name === name || id === name) {
                return id;
            }
        }

        return this.zone(name);
    }

    handle(request: Request): FakeResponse {
        const url = parseUri(request.url());
        const path = trim(url.path.slice('/client/v4'.length), '/');
        const query: Record<string, string> = {};
        for (const pair of url.query.split('&').filter((p) => p !== '' && p !== '0')) {
            const [key, value = ''] = explode('=', pair, 2);
            query[urldecode(key)] = urldecode(value);
        }
        const method = request.method().toUpperCase();
        const data = request.data();
        const body = isPhpArray(data) ? data : [];
        this.calls.push({ method, path, body, query });

        const key = method + ' ' + path;
        const failure = (this.failures[key] ?? []).length > 0 ? this.failures[key].shift() : undefined;
        if (failure !== undefined) {
            return Http.response(isEmptyArray(failure.body) ? FakeCloudflare.error(500, 'Internal error') : failure.body, failure.status);
        }
        if (request.header('Authorization')[0] !== 'Bearer ' + FakeCloudflare.TOKEN) {
            return path === 'user/tokens/verify'
                ? Http.response(FakeCloudflare.error(1000, 'Invalid API Token'), 401)
                : Http.response(FakeCloudflare.error(10000, 'Authentication error'), 403);
        }

        return this.route(method, path, body, query);
    }

    private route(method: string, path: string, body: Json, query: Record<string, string>): FakeResponse {
        const parts = path.split('/');
        const zoneId = parts[1] ?? '';

        if (method === 'GET' && path === 'user/tokens/verify') return FakeCloudflare.ok({ id: 'tok1', status: this.tokenStatus });
        if (method === 'GET' && path === 'accounts') return FakeCloudflare.ok([{ id: 'acc1', name: this.account }]);
        if (method === 'GET' && path === 'zones') return this.page(Object.values(this.zones), query);
        if (parts[0] === 'zones' && !Object.hasOwn(this.zones, zoneId)) {
            return Http.response(FakeCloudflare.error(7003, 'Could not route to /zones/' + zoneId + ', perhaps your object identifier is invalid?'), 404);
        }
        if (method === 'GET' && parts.length === 3 && parts[2] === 'dns_records') {
            return this.page(
                Object.values(this.records[zoneId]).filter(
                    (r) => (!Object.hasOwn(query, 'name.exact') || r.name === query['name.exact']) && (!Object.hasOwn(query, 'type') || r.type === query.type),
                ),
                query,
            );
        }
        if (method === 'POST' && parts.length === 3 && parts[2] === 'dns_records') return this.create(zoneId, body);
        if (method === 'PATCH' && parts.length === 4 && parts[2] === 'dns_records') return this.update(zoneId, parts[3], body);
        if (method === 'DELETE' && parts.length === 4 && parts[2] === 'dns_records') return this.delete(zoneId, parts[3]);
        if (method === 'POST' && parts.length === 3 && parts[2] === 'purge_cache') return this.purge(zoneId, body);
        if (parts[0] === 'accounts' && (parts[2] ?? null) === 'load_balancers') return this.accountLoadBalancers(method, parts.slice(3), body, query);
        if (parts[0] === 'zones' && (parts[2] ?? null) === 'load_balancers') return this.zoneLoadBalancers(zoneId, method, parts.slice(3), body, query);

        return Http.response(FakeCloudflare.error(7000, 'No route for that URI'), 404);
    }

    private create(zoneId: string, body: Json): FakeResponse {
        const clash = Object.values(this.records[zoneId]).find((r) => r.name === body.name && (body.type === 'CNAME') !== (r.type === 'CNAME'));
        if (clash !== undefined) {
            return Http.response(FakeCloudflare.error(81053, 'An A, AAAA, or CNAME record with that host already exists.'), 400);
        }
        const id = 'rec' + zeroPad(this.nextRecord++, 6);
        this.records[zoneId][id] = {
            id,
            type: body.type,
            name: body.name,
            content: body.content,
            proxied: boolval(body.proxied ?? false),
            ttl: body.ttl ?? 1,
            comment: body.comment ?? null,
        };

        return FakeCloudflare.ok(this.records[zoneId][id]);
    }

    private update(zoneId: string, id: string, body: Json): FakeResponse {
        if (!Object.hasOwn(this.records[zoneId], id)) {
            return Http.response(FakeCloudflare.error(81044, 'Record does not exist.'), 404);
        }
        const allowed = ['type', 'content', 'proxied', 'comment'];
        const changes = Object.fromEntries(Object.entries(body as object).filter(([k]) => allowed.includes(k)));
        this.records[zoneId][id] = { ...this.records[zoneId][id], ...changes };

        return FakeCloudflare.ok(this.records[zoneId][id]);
    }

    private delete(zoneId: string, id: string): FakeResponse {
        if (!Object.hasOwn(this.records[zoneId], id)) {
            return Http.response(FakeCloudflare.error(81044, 'Record does not exist.'), 404);
        }
        delete this.records[zoneId][id];

        return FakeCloudflare.ok({ id });
    }

    private purge(zoneId: string, body: Json): FakeResponse {
        this.purges.push({ zone: this.zones[zoneId].name, hosts: arrayValues(toArray(body.hosts ?? [])) });

        return FakeCloudflare.ok({ id: zoneId });
    }

    private accountLoadBalancers(method: string, rest: string[], body: Json, query: Record<string, string>): FakeResponse {
        if (!this.loadBalancingEnabled) {
            return Http.response(FakeCloudflare.error(10000, 'Authentication error: load balancing not permitted'), 403);
        }
        const kind = rest[0] ?? '';
        const id = rest[1] ?? null;
        const fields = isPhpArray(body) ? (body as Record<string, Json>) : {};

        for (const [name, store, prefix, missing] of [
            ['monitors', this.lbMonitors, 'mon', 'Monitor not found'],
            ['pools', this.lbPools, 'pool', 'Pool not found'],
        ] as const) {
            if (kind !== name) continue;
            if (method === 'GET' && id === null) {
                return this.page(Object.values(store), query);
            }
            if (method === 'POST' && id === null) {
                const newId = prefix + zeroPad(this.nextRecord++, 6);
                store[newId] = { id: newId, ...fields };

                return FakeCloudflare.ok(store[newId]);
            }
            if (method === 'PUT' && id !== null) {
                if (!Object.hasOwn(store, id)) {
                    return Http.response(FakeCloudflare.error(1002, missing), 404);
                }
                store[id] = { id, ...fields };

                return FakeCloudflare.ok(store[id]);
            }
            if (method === 'DELETE' && id !== null) {
                if (!Object.hasOwn(store, id)) {
                    return Http.response(FakeCloudflare.error(1002, missing), 404);
                }
                delete store[id];

                return FakeCloudflare.ok({ id });
            }
        }

        return Http.response(FakeCloudflare.error(7000, 'No route for that URI'), 404);
    }

    private zoneLoadBalancers(zoneId: string, method: string, rest: string[], body: Json, query: Record<string, string>): FakeResponse {
        if (!this.loadBalancingEnabled) {
            return Http.response(FakeCloudflare.error(10000, 'Authentication error: load balancing not permitted'), 403);
        }
        const store = (this.loadBalancers[zoneId] ??= {});
        const id = rest[0] ?? null;
        const fields = isPhpArray(body) ? (body as Record<string, Json>) : {};

        if (method === 'GET' && id === null) {
            return this.page(Object.values(store), query);
        }
        if (method === 'POST' && id === null) {
            const newId = 'lb' + zeroPad(this.nextRecord++, 6);
            store[newId] = { id: newId, ...fields };

            return FakeCloudflare.ok(store[newId]);
        }
        if (method === 'PUT' && id !== null) {
            if (!Object.hasOwn(store, id)) {
                return Http.response(FakeCloudflare.error(1002, 'Load balancer not found'), 404);
            }
            store[id] = { id, ...fields };

            return FakeCloudflare.ok(store[id]);
        }
        if (method === 'DELETE' && id !== null) {
            if (!Object.hasOwn(store, id)) {
                return Http.response(FakeCloudflare.error(1002, 'Load balancer not found'), 404);
            }
            delete store[id];

            return FakeCloudflare.ok({ id });
        }

        return Http.response(FakeCloudflare.error(7000, 'No route for that URI'), 404);
    }

    private page(items: Json[], query: Record<string, string>): FakeResponse {
        const per = intval(query.per_page ?? 20);
        const page = Math.max(1, intval(query.page ?? 1));
        const pages = Math.max(1, Math.ceil(items.length / Math.max(1, per)));

        return Http.response({
            success: true,
            errors: [],
            messages: [],
            result: arraySlice(items, (page - 1) * per, per),
            result_info: { page, per_page: per, count: items.length, total_count: items.length, total_pages: pages },
        });
    }

    private static ok(result: Json): FakeResponse {
        return Http.response({ success: true, errors: [], messages: [], result });
    }

    static error(code: number, message: string): { success: false; errors: { code: number; message: string }[]; messages: never[]; result: null } {
        return { success: false, errors: [{ code, message }], messages: [], result: null };
    }
}
