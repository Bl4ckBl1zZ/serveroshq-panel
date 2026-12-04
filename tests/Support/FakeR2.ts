/**
 * Mirrors tests/Support/FakeR2.php: a small stand-in for Cloudflare's R2, API token and
 * GraphQL Analytics endpoints and R2's S3 endpoint, so tests never call the real ones.
 * Each token says which accounts it reaches and whether it may use R2, make tokens
 * (account or user owned) and read analytics. Anything else on api.cloudflare.com goes
 * to a FakeCloudflare when one is given, so a connected Cloudflare account can be reused.
 *
 *   const cloudflare = new FakeCloudflare();
 *   const r2 = FakeR2.install(cloudflare);
 *   r2.token(FakeR2.TOKEN, undefined, undefined, ['user']);   // PHP: token(FakeR2::TOKEN, make: ['user'])
 *   r2.failNext('GET', `accounts/${FakeR2.ACCOUNT}/r2/buckets`, 403, FakeCloudflare.error(10042, 'Please enable R2 through the Cloudflare Dashboard.'));
 *   expect(r2.called()).toEqual(['GET accounts', `GET accounts/${FakeR2.ACCOUNT}/r2/buckets`]);
 *   expect(r2.madeToken()!.policies[0].resources).toEqual({ [`com.cloudflare.edge.r2.bucket.${FakeR2.ACCOUNT}_default_serveros-acme-backups`]: '*' });
 */
import { type FakeResponse, Http, type Request } from '@/server/httpClient';
import { parseUri } from '@/server/httpClient/message';
import { parseStr } from '@/server/httpClient/php';
import { now } from '@/server/laravel/clock';
import { intval, ltrim, strval, trim } from '@/server/laravel/php';
import { FakeCloudflare } from './FakeCloudflare';
import { type PhpArray, arrayCast, arrayValues, isEmptyArray, mapStrval, phpDecoded } from './support/cloudFakeArrays';

export interface FakeR2Token {
    accounts: Record<string, string>;
    r2: boolean;
    make: string[];
    analytics: boolean;
}

export interface FakeR2MadeToken {
    kind: string;
    name: string;
    policies: PhpArray[];
    value: string;
}

export interface FakeR2Call {
    method: string;
    path: string;
    body: PhpArray;
    query: Record<string, string>;
    jurisdiction: string | null;
}

export class FakeR2 {
    static readonly TOKEN = 'fake-r2-token-for-tests-0123456789';

    static readonly ACCOUNT = 'ab12ab12ab12ab12ab12ab12ab12ab12';

    static readonly WRITE_GROUP = 'fakegroupr2bucketitemwrite000001';

    tokens: Record<string, FakeR2Token> = {};

    /** By jurisdiction and name, like "default/backups". */
    buckets: Record<string, PhpArray> = {};

    /** Lifecycle rules by jurisdiction and name. */
    lifecycle: Record<string, PhpArray[]> = {};

    /** Tokens ServerOS made, by id. */
    made: Record<string, FakeR2MadeToken> = {};

    /** S3 keys made by hand: access key id => bucket. */
    pasted: Record<string, string> = {};

    /** By GraphQL bucket name. */
    storage: Record<string, { objectCount: number; payloadSize: number; metadataSize: number }> = {};

    uploads: { key: string; path: string }[] = [];

    calls: FakeR2Call[] = [];

    private failures: Record<string, { status: number; body: PhpArray }[]> = {};

    private next = 1;

    private cloudflare: FakeCloudflare | null = null;

    static install(cloudflare: FakeCloudflare | null = null, strict = true): FakeR2 {
        const fake = new FakeR2();
        fake.cloudflare = cloudflare;
        fake.token(FakeR2.TOKEN);
        if (strict) {
            Http.preventStrayRequests();
        }
        Http.fake({
            'api.cloudflare.com/*': (request: Request) => fake.handle(request),
            '*.r2.cloudflarestorage.com/*': (request: Request) => fake.s3(request),
        });

        return fake;
    }

    token(token: string, accounts: Record<string, string> | null = null, r2 = true, make: string[] = ['account', 'user'], analytics = true): this {
        this.tokens[token] = { accounts: accounts ?? { [FakeR2.ACCOUNT]: 'Acme' }, r2, make, analytics };

        return this;
    }

    bucket(name: string, jurisdiction = 'default'): void {
        this.buckets[`${jurisdiction}/${name}`] = { name, creation_date: now().toIso8601ZuluString(), location: 'weur', jurisdiction, storage_class: 'Standard' };
    }

    pastedKey(accessKey: string, bucket: string): void {
        this.pasted[accessKey] = bucket;
    }

    failNext(method: string, path: string, status: number, body: PhpArray = []): this {
        (this.failures[method.toUpperCase() + ' ' + path] ??= []).push({ status, body });

        return this;
    }

    called(): string[] {
        return this.calls.map((call) => call.method + ' ' + call.path);
    }

    bodyOf(method: string, path: string): PhpArray | null {
        for (const call of [...this.calls].reverse()) {
            if (call.method === method && call.path === path) {
                return call.body;
            }
        }

        return null;
    }

    madeToken(): FakeR2MadeToken | null {
        const made = Object.values(this.made);

        return made.length === 0 ? null : made[made.length - 1];
    }

    handle(request: Request): FakeResponse {
        const url = parseUri(request.url());
        const path = trim(url.path.substring('/client/v4'.length), '/');
        const query = phpDecoded(parseStr(url.query));
        const method = request.method().toUpperCase();

        if (!this.ours(path)) {
            return this.cloudflare?.handle(request) ?? Http.response(FakeCloudflare.error(7000, 'No route for that URI'), 404);
        }

        const body: PhpArray = method === 'GET' || method === 'DELETE' ? [] : arrayCast(phpDecoded(request.data()));
        const jurisdiction = request.header('cf-r2-jurisdiction')[0] ?? null;
        this.calls.push({ method, path, body, query: mapStrval(query), jurisdiction });

        const key = method + ' ' + path;
        const failure = (this.failures[key] ?? []).shift();
        if (failure !== undefined) {
            return Http.response(isEmptyArray(failure.body) ? FakeCloudflare.error(10001, 'Internal error') : failure.body, failure.status);
        }
        const auth = strval(request.header('Authorization')[0] ?? '');
        const tokenKey = auth.substring(7);
        const token = Object.hasOwn(this.tokens, tokenKey) ? this.tokens[tokenKey] : null;
        if (!auth.startsWith('Bearer ') || token === null) {
            return Http.response(FakeCloudflare.error(10000, 'Authentication error'), 403);
        }

        return this.route(method, path, body, mapStrval(query), jurisdiction ?? 'default', token);
    }

    private ours(path: string): boolean {
        return path === 'accounts' || path === 'graphql' || (path.startsWith('user/tokens') && path !== 'user/tokens/verify') || /^accounts\/[^/]+\/(r2|tokens)(\/|$)/.test(path);
    }

    private route(method: string, path: string, body: PhpArray, query: Record<string, string>, jurisdiction: string, token: FakeR2Token): FakeResponse {
        if (path === 'accounts') {
            return FakeR2.ok(
                Object.entries(token.accounts).map(([id, name]) => ({ id, name })),
                { page: 1, per_page: 50, total_pages: 1 },
            );
        }
        if (path === 'graphql') {
            return this.graphql(body, token);
        }
        if (path.startsWith('user/tokens')) {
            return this.tokensRoute(method, path, 'user', body, query, token);
        }

        const parts = path.split('/');
        const account = parts[1];
        if (!Object.hasOwn(token.accounts, account)) {
            return Http.response(FakeCloudflare.error(9109, 'Unauthorized to access requested resource'), 403);
        }
        if (parts[2] === 'tokens') {
            return this.tokensRoute(method, parts.slice(2).join('/'), 'account', body, query, token);
        }
        if (!token.r2) {
            return Http.response(FakeCloudflare.error(10000, 'Authentication error'), 403);
        }

        if (method === 'GET' && parts.length === 4) {
            return FakeR2.ok(
                {
                    buckets: Object.values(this.buckets).filter(
                        (b) => b.jurisdiction === jurisdiction && (query.name_contains === undefined || strval(b.name).includes(query.name_contains)),
                    ),
                },
                { cursor: '', per_page: intval(query.per_page ?? 20) },
            );
        }
        if (method === 'POST' && parts.length === 4) {
            return this.createBucket(body, jurisdiction);
        }
        if (method === 'PUT' && parts.length === 6 && parts[5] === 'lifecycle') {
            return this.setLifecycle(parts[4], jurisdiction, body);
        }

        return Http.response(FakeCloudflare.error(7000, 'No route for that URI'), 404);
    }

    private createBucket(body: PhpArray, jurisdiction: string): FakeResponse {
        const name = strval(body.name ?? '');
        if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(name)) {
            return Http.response(FakeCloudflare.error(10005, 'The bucket name is not valid.'), 400);
        }
        if (Object.hasOwn(this.buckets, `${jurisdiction}/${name}`)) {
            return Http.response(FakeCloudflare.error(10004, 'The bucket you tried to create already exists, and you own it.'), 409);
        }
        this.buckets[`${jurisdiction}/${name}`] = {
            name,
            creation_date: now().toIso8601ZuluString(),
            location: body.locationHint ?? 'weur',
            jurisdiction,
            storage_class: body.storageClass ?? 'Standard',
        };
        this.lifecycle[`${jurisdiction}/${name}`] = [
            { id: 'Default Multipart Abort Rule', enabled: true, conditions: { prefix: '' }, abortMultipartUploadsTransition: { condition: { type: 'Age', maxAge: 604800 } } },
        ];

        return FakeR2.ok(this.buckets[`${jurisdiction}/${name}`]);
    }

    private setLifecycle(name: string, jurisdiction: string, body: PhpArray): FakeResponse {
        if (!Object.hasOwn(this.buckets, `${jurisdiction}/${name}`)) {
            return Http.response(FakeCloudflare.error(10006, 'The specified bucket does not exist.'), 404);
        }
        this.lifecycle[`${jurisdiction}/${name}`] = arrayValues(arrayCast(body.rules ?? []));

        return FakeR2.ok([]);
    }

    /** PHP's private `tokens()` method (renamed: in JS it would clash with the public `tokens` property). */
    private tokensRoute(method: string, path: string, kind: string, body: PhpArray, query: Record<string, string>, token: FakeR2Token): FakeResponse {
        if (!token.make.includes(kind)) {
            return Http.response(FakeCloudflare.error(9109, 'Unauthorized to access requested resource'), 403);
        }
        const rest = trim(path.replace(/^(user\/)?tokens/, ''), '/');

        if (method === 'GET' && rest === 'permission_groups') {
            const groups = [
                { id: FakeR2.WRITE_GROUP, name: 'Workers R2 Storage Bucket Item Write', scopes: ['com.cloudflare.edge.r2.bucket'] },
                { id: 'fakegroupr2bucketitemread0000001', name: 'Workers R2 Storage Bucket Item Read', scopes: ['com.cloudflare.edge.r2.bucket'] },
            ];

            return FakeR2.ok(groups.filter((g) => query.name === undefined || g.name === query.name));
        }
        if (method === 'POST' && rest === '') {
            const id = 'faker2tokenid' + String(this.next++).padStart(4, '0');
            const value = 'fake-r2-made-token-value-' + id;
            this.made[id] = { kind, name: strval(body.name ?? ''), policies: arrayValues(arrayCast(body.policies ?? [])), value };

            return FakeR2.ok({ id, name: body.name ?? '', status: 'active', value, policies: body.policies ?? [] });
        }
        if (method === 'DELETE' && rest !== '') {
            if (!Object.hasOwn(this.made, rest) || this.made[rest].kind !== kind) {
                return Http.response(FakeCloudflare.error(1003, 'Token not found'), 404);
            }
            delete this.made[rest];

            return FakeR2.ok({ id: rest });
        }

        return Http.response(FakeCloudflare.error(7000, 'No route for that URI'), 404);
    }

    private graphql(body: PhpArray, token: FakeR2Token): FakeResponse {
        const vars: PhpArray = arrayCast(body.variables ?? []);
        if (!token.analytics || !Object.hasOwn(token.accounts, strval(vars.accountTag ?? ''))) {
            return Http.response({ data: null, errors: [{ message: 'not authorized for that account', path: ['viewer', 'accounts'] }] });
        }
        const bucketName = strval(vars.bucketName ?? '');
        const stored = Object.hasOwn(this.storage, bucketName) ? this.storage[bucketName] : null;

        return Http.response({ data: { viewer: { accounts: [{ r2StorageAdaptiveGroups: stored === null ? [] : [{ max: stored }] }] } }, errors: null });
    }

    s3(request: Request): FakeResponse {
        const url = parseUri(request.url());
        const path = url.path;
        const bucket = ltrim(path, '/').split('/')[0];
        const host = url.host;
        const jurisdiction = host.includes('.eu.') ? 'eu' : 'default';
        this.calls.push({ method: request.method().toUpperCase(), path: 's3:' + host + path, body: [], query: [] as unknown as Record<string, string>, jurisdiction });
        const auth = strval(request.header('Authorization')[0] ?? '');
        const match = /Credential=([^/]+)\/\d{8}\/auto\/s3\/aws4_request/.exec(auth);
        const access = match === null ? null : match[1];
        const resource = 'com.cloudflare.edge.r2.bucket.' + host.split('.')[0] + '_' + jurisdiction + '_' + bucket;
        const made = access === null ? null : Object.hasOwn(this.made, access) ? this.made[access] : null;
        const pastedKey = strval(access);

        let code: string | null = null;
        if (!Object.hasOwn(this.buckets, `${jurisdiction}/${bucket}`)) {
            code = 'NoSuchBucket';
        } else if (made === null && !Object.hasOwn(this.pasted, pastedKey)) {
            code = 'InvalidAccessKeyId';
        } else if (made !== null && !FakeR2.isset(made.policies[0]?.resources, resource)) {
            code = 'AccessDenied';
        } else if (made === null && this.pasted[pastedKey] !== bucket) {
            code = 'AccessDenied';
        }
        if (code !== null) {
            return Http.response(`<?xml version="1.0" encoding="UTF-8"?><Error><Code>${code}</Code><Message>Nope</Message></Error>`, code === 'NoSuchBucket' ? 404 : 403);
        }
        this.uploads.push({ key: strval(access), path });

        return Http.response('', 200);
    }

    /** `isset($array[$key])`: the key is there and not null. */
    private static isset(array: unknown, key: string): boolean {
        if (array === null || typeof array !== 'object') return false;
        const value = (array as PhpArray)[key];

        return Object.hasOwn(array, key) && value !== null && value !== undefined;
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    private static ok(result: any, info: PhpArray | null = null): FakeResponse {
        return Http.response({ success: true, errors: [], messages: [], result, ...(info === null ? {} : { result_info: info }) });
    }
}
