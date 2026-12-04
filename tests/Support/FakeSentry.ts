/**
 * Mirrors tests/Support/FakeSentry.php.
 *
 * A stand-in for Sentry's web API, on sentry.io and its US region: one
 * organization with two projects, releases with their deploys, every call
 * recorded, and failures on demand.
 *
 *   const sentry = FakeSentry.install();
 *   sentry.failNext('POST', 'organizations/acme/releases', 500);
 *   expect(sentry.bodyOf('POST', 'organizations/acme/releases')?.version).toBe('abc123');
 */
import { type FakeResponse, Http, parseStr, type Request } from '@/server/httpClient';
import { parseUri } from '@/server/httpClient/message';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

export interface SentryCall {
    method: string;
    host: string;
    path: string;
    body: Json;
    query: Record<string, Json>;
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

function toStr(value: unknown): string {
    if (value === null || value === undefined || value === false) return '';
    if (value === true) return '1';
    return String(value);
}

/** PHP `rawurldecode`, which never throws on a stray `%`. */
function rawurldecode(value: string): string {
    return value.replace(/(%[0-9A-Fa-f]{2})+/g, (m) => {
        try {
            return decodeURIComponent(m);
        } catch {
            return Buffer.from(m.split('%').slice(1).map((h) => parseInt(h, 16))).toString('latin1');
        }
    });
}

/** PHP's loose `==` on the scalars and arrays array_unique(SORT_REGULAR) compares. */
function looseEqual(a: unknown, b: unknown): boolean {
    if (a !== null && b !== null && typeof a === 'object' && typeof b === 'object') {
        const ka = Object.keys(a);
        const kb = Object.keys(b);
        if (ka.length !== kb.length) return false;
        return ka.every((k) => Object.hasOwn(b, k) && looseEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
    }
    if (a === b) return true;
    if ((typeof a === 'number' || typeof a === 'string') && (typeof b === 'number' || typeof b === 'string')) return String(a) === String(b);
    return false;
}

/** array_values(array_unique($list, SORT_REGULAR)): the first of each equal group. */
function unique(list: Json[]): Json[] {
    const out: Json[] = [];
    for (const item of list) {
        if (!out.some((kept) => looseEqual(kept, item))) out.push(item);
    }
    return out;
}

const project = (p: unknown) => ({ id: p === 'api' ? '11' : '12', slug: p, newGroups: 0 });

export class FakeSentry {
    static readonly TOKEN = 'sntryu_test0123456789abcdef0123456789abcdef0123';

    releases: Record<string, Json> = {};

    calls: SentryCall[] = [];

    rejectCommits = false;

    private failures: Record<string, { status: number; body: Json }[]> = {};

    static install(strict = true): FakeSentry {
        const fake = new FakeSentry();
        if (strict) {
            Http.preventStrayRequests();
        }
        Http.fake({ 'sentry.io/*': (request: Request) => fake.handle(request) });

        return fake;
    }

    failNext(method: string, path: string, status: number, body: Json = []): this {
        (this.failures[method.toUpperCase() + ' ' + path] ??= []).push({ status, body });

        return this;
    }

    called(): string[] {
        return this.calls.map((c) => c.method + ' ' + c.path);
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
        const path = url.path.slice('/api/0'.length).replace(/^\/+|\/+$/g, '');
        const query = parseStr(url.query);
        const method = request.method().toUpperCase();
        const body = toArray(request.data());
        this.calls.push({ method, host: url.host, path, body, query });

        const key = method + ' ' + path;
        if ((this.failures[key] ?? []).length > 0) {
            const failure = this.failures[key].shift() as { status: number; body: Json };

            return Http.response(isEmpty(failure.body) ? { detail: 'Internal Error' } : failure.body, failure.status);
        }
        if ((request.header('Authorization')[0] ?? null) !== 'Bearer ' + FakeSentry.TOKEN) {
            return Http.response({ detail: 'Invalid token' }, 401);
        }
        const parts = path.split('/');
        if ((parts[0] ?? null) !== 'organizations' || (parts[1] ?? null) !== 'acme') {
            return Http.response({ detail: 'The requested resource does not exist' }, 404);
        }
        const rest = parts.slice(2);
        const version = rest[1] !== undefined ? rawurldecode(rest[1]) : null;

        if (method === 'GET' && rest.length === 0) {
            return Http.response({
                id: '1',
                slug: 'acme',
                name: 'Acme',
                links: { organizationUrl: 'https://acme.sentry.io', regionUrl: 'https://us.sentry.io' },
            });
        }
        if (method === 'GET' && rest.length === 1 && rest[0] === 'projects') {
            return Http.response([
                { id: '11', slug: 'api', name: 'api', platform: 'php' },
                { id: '12', slug: 'web', name: 'Web app', platform: 'javascript' },
            ]);
        }
        if (method === 'POST' && rest.length === 1 && rest[0] === 'releases') {
            return this.create(body);
        }
        if (method === 'GET' && (rest[0] ?? null) === 'releases' && rest.length === 2) {
            return this.has(version)
                ? Http.response(this.releases[version as string])
                : Http.response({ detail: 'The requested resource does not exist' }, 404);
        }
        if (method === 'PUT' && (rest[0] ?? null) === 'releases' && rest.length === 2) {
            return this.update(toStr(version), body);
        }
        if (method === 'POST' && (rest[0] ?? null) === 'releases' && (rest[2] ?? null) === 'deploys') {
            return this.deploy(toStr(version), body);
        }

        return Http.response({ detail: 'Not found' }, 404);
    }

    /** PHP `isset($this->releases[$version])` (a null version is the '' key). */
    private has(version: string | null): boolean {
        const key = version ?? '';
        return Object.hasOwn(this.releases, key) && this.releases[key] !== null;
    }

    private create(body: Json): FakeResponse {
        if (this.rejectCommits && body.commits !== undefined && body.commits !== null) {
            return Http.response({ commits: ['Unable to create commits for this repository.'] }, 400);
        }
        const version = toStr(body.version ?? '');
        if (this.has(version)) {
            const added = Object.values(toArray(body.projects)).map(project);
            this.releases[version].projects = unique([...this.releases[version].projects, ...added]);

            return Http.response(this.releases[version], 208);
        }
        this.releases[version] = {
            version,
            ref: body.ref ?? null,
            commits: body.commits ?? [],
            projects: Object.values(toArray(body.projects ?? [])).map(project),
            deploys: [],
            dateReleased: null,
            newGroups: 0,
        };

        return Http.response(this.releases[version], 201);
    }

    private update(version: string, body: Json): FakeResponse {
        if (!this.has(version)) {
            return Http.response({ detail: 'The requested resource does not exist' }, 404);
        }
        this.releases[version].dateReleased = body.dateReleased ?? null;

        return Http.response(this.releases[version]);
    }

    private deploy(version: string, body: Json): FakeResponse {
        if (!this.has(version)) {
            return Http.response({ detail: 'The requested resource does not exist' }, 404);
        }
        this.releases[version].deploys.push(body);

        return Http.response({ id: String(this.releases[version].deploys.length), ...body }, 201);
    }
}
