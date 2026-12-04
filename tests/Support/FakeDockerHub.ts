/**
 * Mirrors tests/Support/FakeDockerHub.php.
 *
 * A small stand-in for the Docker Hub API (hub.docker.com/v2) and Docker
 * Hub's registry (registry-1.docker.io, with tokens from auth.docker.io),
 * so tests never call the real ones. It keeps users and the namespaces
 * they can see, repositories with their tags and the digest each tag
 * points at, records every call, and can fail the next call to a path.
 *
 *   const hub = FakeDockerHub.install()
 *       .user('liam', FakeDockerHub.TOKEN, ['acme'])
 *       .repository('acme/web', { latest: 'sha256:...', edge: 'sha256:...' }, true, {}, 3000);
 *   hub.push('acme/web', 'latest', 'sha256:...');
 *   hub.failNext('namespaces/acme/repositories', 500);
 *   expect(hub.called('hub.docker.com')).toContain('GET namespaces/acme/repositories');
 *
 * Tags are a plain object (name => digest), so integer-like tag names ('1', '20') come
 * first in JS where PHP keeps insertion order; tests use names like 'latest' and 'edge'.
 */
import { type FakeResponse, Http, type Request, parseStr } from '@/server/httpClient';
import { parseUri } from '@/server/httpClient/message';
import { hashEquals } from '@/server/laravel/hmac';
import { boolval, intval, strval } from '@/server/laravel/php';
import { type Json, arraySlice, base64Decode, explode, toArray, urldecode } from './support/phpFakeHelpers';

export interface DockerHubUser {
    token: string;
    namespaces: string[];
}

export interface DockerHubCall {
    method: string;
    host: string;
    path: string;
    query: Record<string, Json>;
    body: Json;
    auth: string | null;
}

export class FakeDockerHub {
    static readonly TOKEN = 'fake-docker-hub-token-for-tests';

    static readonly OTHER_TOKEN = 'fake-docker-hub-other-token-for-tests';

    /** by username */
    users: Record<string, DockerHubUser> = {};

    /** by namespace/name */
    repositories: Record<string, Record<string, Json>> = {};

    calls: DockerHubCall[] = [];

    private failures: Record<string, { status: number; body: Json }[]> = {};

    private issued = 0;

    static install(strict = true): FakeDockerHub {
        const fake = new FakeDockerHub();
        if (strict) {
            Http.preventStrayRequests();
        }
        Http.fake({
            'hub.docker.com/v2/*': (request: Request) => fake.hub(request),
            'auth.docker.io/token*': (request: Request) => fake.registryToken(request),
            'registry-1.docker.io/v2/*': (request: Request) => fake.registry(request),
        });

        return fake;
    }

    user(username: string, token: string = FakeDockerHub.TOKEN, organizations: string[] = []): this {
        this.users[username] = { token, namespaces: [username, ...organizations] };

        return this;
    }

    /**
     * @param tags name => digest
     */
    repository(
        path: string,
        tags: Record<string, string> = { latest: 'sha256:' + 'a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1' },
        isPrivate = true,
        overrides: Record<string, Json> = {},
        port: number | null = null,
    ): this {
        const [namespace, name] = explode('/', path, 2);
        this.repositories[path] = {
            name,
            namespace,
            repository_type: 'image',
            is_private: isPrivate,
            description: '',
            pull_count: 12,
            last_updated: '2026-11-2' + Object.keys(this.repositories).length + 'T10:00:00.000000Z',
            ...overrides,
            _tags: tags,
            _port: port,
        };

        return this;
    }

    /** Points a tag at a new image, as a push does. */
    push(path: string, tag: string, digest: string): this {
        const repo = (this.repositories[path] ??= {});
        (repo._tags ??= {})[tag] = digest;

        return this;
    }

    failNext(path: string, status: number, body: Json = []): this {
        (this.failures[path] ??= []).push({ status, body });

        return this;
    }

    called(host: string | null = null): string[] {
        return this.calls.filter((call) => host === null || call.host === host).map((call) => call.method + ' ' + call.path);
    }

    private hub(request: Request): FakeResponse {
        const path = parseUri(request.url()).path.replace(/^\/v2\//, '');
        this.record(request, 'hub.docker.com', path);

        if (Object.hasOwn(this.failures, path) && this.failures[path].length > 0) {
            const failure = this.failures[path].shift() as { status: number; body: Json };

            return Http.response(failure.body, failure.status);
        }

        if (request.method() === 'POST' && path === 'auth/token') {
            const identifier = strval(request.data().identifier ?? '');
            const user = Object.hasOwn(this.users, identifier) ? this.users[identifier] : null;
            if (user === null || !hashEquals(user.token, strval(request.data().secret ?? ''))) {
                return Http.response({ message: 'Incorrect authentication credentials', errinfo: null }, 401);
            }
            this.issued++;

            return Http.response({ access_token: 'fake-hub-access-' + strval(request.data().identifier) + '-' + this.issued });
        }

        const username = this.bearer(request);
        if (username === null) {
            return Http.response({ message: 'unauthorized', errinfo: null }, 401);
        }
        const sees = this.users[username].namespaces;

        let m = /^namespaces\/([^/]+)\/repositories$/.exec(path);
        if (m) {
            if (!sees.includes(m[1])) {
                return Http.response({ message: 'not found', errinfo: null }, 404);
            }
            const namespace = m[1];
            const rows = Object.values(this.repositories).filter((repo) => repo.namespace === namespace);

            return this.page(
                request,
                rows.map((repo) => Object.fromEntries(Object.entries(repo).filter(([k]) => k !== '_tags' && k !== '_port'))),
            );
        }
        m = /^namespaces\/([^/]+)\/repositories\/([^/]+)\/tags(?:\/([^/]+))?$/.exec(path);
        if (m) {
            const repo = this.repositories[m[1] + '/' + m[2]] ?? null;
            if (repo === null || !sees.includes(m[1])) {
                return Http.response({ message: 'not found', errinfo: null }, 404);
            }
            const tags: Record<string, Json> = {};
            let n = 0;
            for (const [name, digest] of Object.entries(repo._tags as Record<string, string>)) {
                n++;
                tags[name] = {
                    id: n,
                    name: String(name),
                    full_size: 52_000_000 + n,
                    last_updated: '2026-11-2' + n + 'T09:00:00.000000Z',
                    tag_last_pushed: '2026-11-2' + n + 'T09:00:00.000000Z',
                    digest,
                    images: [
                        {
                            architecture: 'amd64',
                            os: 'linux',
                            variant: null,
                            size: 52_000_000 + n,
                            digest: 'sha256:' + 'e'.repeat(64),
                            status: 'active',
                            layers: repo._port === null ? [] : [{ digest: null, size: 0, instruction: 'EXPOSE ' + strval(repo._port) + '/tcp' }],
                        },
                    ],
                };
            }
            if (m[3] !== undefined) {
                const tag = urldecode(m[3]);

                return Object.hasOwn(tags, tag) ? Http.response(tags[tag]) : Http.response({ message: 'not found', errinfo: null }, 404);
            }

            return this.page(request, Object.values(tags));
        }

        return Http.response({ message: 'not found', errinfo: null }, 404);
    }

    private page(request: Request, rows: Json[]): FakeResponse {
        const query = parseStr(parseUri(request.url()).query);
        const size = Math.max(1, intval(query.page_size ?? 10));
        const page = Math.max(1, intval(query.page ?? 1));
        const slice = arraySlice(rows, (page - 1) * size, size);

        return Http.response({
            count: rows.length,
            next: page * size < rows.length ? 'https://hub.docker.com/v2/next?page=' + (page + 1) : null,
            previous: null,
            results: slice,
        });
    }

    private registryToken(request: Request): FakeResponse {
        this.record(request, 'auth.docker.io', 'token');
        const auth = request.header('Authorization')[0] ?? '';
        if (auth !== '') {
            const [user, secret = ''] = explode(':', base64Decode(auth.slice(6)), 2);
            if (!Object.hasOwn(this.users, user) || !hashEquals(this.users[user].token, secret)) {
                return Http.response({ details: 'incorrect username or password' }, 401);
            }

            return Http.response({ token: 'pull-token-' + user });
        }

        return Http.response({ token: 'pull-token-anonymous' });
    }

    private registry(request: Request): FakeResponse {
        const path = parseUri(request.url()).path.replace(/^\/v2\//, '');
        this.record(request, 'registry-1.docker.io', path);
        const m = /^(.+)\/manifests\/([^/]+)$/.exec(path);
        if (!m) {
            return Http.response('', 404);
        }
        const repo = this.repositories[m[1]] ?? null;
        const auth = request.header('Authorization')[0] ?? '';
        if (!auth.startsWith('Bearer pull-token-')) {
            return Http.response('', 401, { 'WWW-Authenticate': 'Bearer realm="https://auth.docker.io/token",service="registry.docker.io",scope="repository:' + m[1] + ':pull"' });
        }
        const user = auth.slice('Bearer pull-token-'.length);
        if (repo === null || (boolval(repo.is_private ?? false) && !(this.users[user]?.namespaces ?? []).includes(repo.namespace))) {
            return Http.response('', 401, {
                'WWW-Authenticate': 'Bearer realm="https://auth.docker.io/token",service="registry.docker.io",scope="repository:' + m[1] + ':pull",error="insufficient_scope"',
            });
        }
        const tags: Record<string, string> = repo._tags ?? {};
        const tag = urldecode(m[2]);
        const digest = Object.hasOwn(tags, tag) ? tags[tag] : null;

        return digest === null ? Http.response('', 404) : Http.response('', 200, { 'Docker-Content-Digest': digest });
    }

    private bearer(request: Request): string | null {
        const auth = request.header('Authorization')[0] ?? '';
        const m = /^Bearer fake-hub-access-(.+)-\d+$/.exec(auth);
        if (!m) {
            return null;
        }

        return Object.hasOwn(this.users, m[1]) ? m[1] : null;
    }

    private record(request: Request, host: string, path: string): void {
        const query = parseStr(parseUri(request.url()).query);
        this.calls.push({
            method: request.method(),
            host,
            path,
            query,
            body: request.isJson() ? toArray(request.data()) : [],
            auth: request.header('Authorization')[0] ?? null,
        });
    }
}
