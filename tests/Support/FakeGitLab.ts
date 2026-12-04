/**
 * Mirrors tests/Support/FakeGitLab.php.
 *
 * A small stand-in for the GitLab REST API on gitlab.com and on a
 * self-managed instance, so tests never call the real one. It keeps
 * projects with their branches, commits, files and webhooks, records every
 * call, and can be told to fail the next call to a path.
 *
 *   const gitlab = FakeGitLab.install();
 *   gitlab.project(42, 'acme/web', { 'package.json': '{}' }, { main: 'a'.repeat(40) });
 *   gitlab.title('acme/web', 'a'.repeat(40), 'Fix the login page');
 *   gitlab.failNext('GET', 'projects/acme%2Fweb', 500);
 *   expect(gitlab.called('POST')).toEqual(['POST projects/acme%2Fweb/hooks']);
 *
 * Recorded paths keep a `/` inside a segment encoded as `%2F`, as in PHP.
 */
import { type FakeResponse, Http, type Request, parseStr } from '@/server/httpClient';
import { parseUri } from '@/server/httpClient/message';
import { intval, strval, trim } from '@/server/laravel/php';
import { type Json, arraySlice, isEmptyArray, isPhpArray, rawurldecode } from './support/phpFakeHelpers';

export interface GitLabCall {
    method: string;
    host: string;
    path: string;
    query: Record<string, Json>;
    body: Json;
    token: string | null;
}

export interface GitLabHook {
    id: number;
    project_id: Json;
    url: Json;
    token: Json;
    push_events: Json;
    alert_status: string;
}

/** PHP `$list === [...]` for lists of strings. */
function same(a: string[], b: string[]): boolean {
    return a.length === b.length && a.every((v, i) => v === b[i]);
}

export class FakeGitLab {
    static readonly TOKEN = 'glpat-test-token-0123456789abcdef';

    static readonly HOOKS_TOKEN = 'glpat-hooks-token-0123456789abcdef';

    scopes: string[] = ['read_api', 'read_repository'];

    /** by lowercased path */
    projects: Record<string, Record<string, Json>> = {};

    hooks: Record<number, GitLabHook> = {};

    calls: GitLabCall[] = [];

    private failures: Record<string, { status: number; body: Json }[]> = {};

    private nextHook = 300;

    static install(hosts: string[] = ['gitlab.com', 'gitlab.example.com'], strict = true): FakeGitLab {
        const fake = new FakeGitLab();
        if (strict) {
            Http.preventStrayRequests();
        }
        const routes: Record<string, (request: Request) => FakeResponse> = {};
        for (const host of hosts) {
            routes[`${host}/api/v4/*`] = (request: Request) => fake.handle(request);
        }
        Http.fake(routes);

        return fake;
    }

    /**
     * @param files path => contents, on every branch
     * @param branches name => commit
     */
    project(
        id: number,
        path: string,
        files: Record<string, string> = {},
        branches: Record<string, string> = { main: '1111111111111111111111111111111111111111' },
        overrides: Record<string, Json> = {},
    ): this {
        this.projects[path.toLowerCase()] = {
            id,
            path_with_namespace: path,
            name_with_namespace: path.replaceAll('/', ' / '),
            web_url: 'https://gitlab.com/' + path,
            default_branch: Object.keys(branches)[0] ?? 'main',
            visibility: 'private',
            last_activity_at: '2026-11-20T10:00:00.000Z',
            empty_repo: false,
            archived: false,
            ...overrides,
            _files: files,
            _branches: branches,
            _titles: {},
        };

        return this;
    }

    title(path: string, commit: string, title: string): this {
        this.projects[path.toLowerCase()]._titles[commit] = title;

        return this;
    }

    failNext(method: string, path: string, status: number, body: Json = []): this {
        (this.failures[method.toUpperCase() + ' ' + path] ??= []).push({ status, body });

        return this;
    }

    called(method: string | null = null): string[] {
        return this.calls.filter((call) => method === null || call.method === method).map((call) => call.method + ' ' + call.path);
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
        const raw = url.path.slice('/api/v4/'.length);
        const segments = raw.split('/').map((s) => rawurldecode(s));
        const path = segments.map((s) => s.replaceAll('/', '%2F')).join('/');
        const query = parseStr(url.query);
        const method = request.method().toUpperCase();
        const data = request.data();
        const body = isPhpArray(data) ? data : [];
        const token: string | null = request.header('PRIVATE-TOKEN')[0] ?? null;
        this.calls.push({ method, host: url.host, path, query, body, token });

        const key = method + ' ' + path;
        const failure = (this.failures[key] ?? []).length > 0 ? this.failures[key].shift() : undefined;
        if (failure !== undefined) {
            return Http.response(isEmptyArray(failure.body) ? { message: '500 Internal Server Error' } : failure.body, failure.status);
        }

        const anonymous = token === null;
        if (!anonymous && ![FakeGitLab.TOKEN, FakeGitLab.HOOKS_TOKEN].includes(token)) {
            return Http.response({ message: '401 Unauthorized' }, 401);
        }
        const scopes = token === FakeGitLab.HOOKS_TOKEN ? ['api'] : this.scopes;

        if (same(segments, ['user'])) {
            return anonymous ? Http.response({ message: '401 Unauthorized' }, 401) : Http.response({ id: 7, username: 'liam', name: 'Liam' });
        }
        if (same(segments, ['personal_access_tokens', 'self'])) {
            return Http.response({ id: 1, name: 'ServerOS', scopes, active: true });
        }
        if (same(segments, ['projects']) && method === 'GET') {
            const list = Object.values(this.projects)
                .filter(() => !anonymous)
                .map((p) => this.public(p));
            const page = Math.max(1, intval(query.page ?? 1));
            const per = Math.max(1, intval(query.per_page ?? 20));

            return Http.response(arraySlice(list, (page - 1) * per, per));
        }
        if ((segments[0] ?? null) !== 'projects' || segments[1] === undefined) {
            return Http.response({ message: '404 Not Found' }, 404);
        }

        const projectKey = segments[1].toLowerCase();
        const project = Object.hasOwn(this.projects, projectKey) ? this.projects[projectKey] : null;
        if (project === null || (anonymous && project.visibility !== 'public')) {
            return Http.response({ message: '404 Project Not Found' }, 404);
        }
        const rest = segments.slice(2);
        const files = project._files as Record<string, string>;
        const branches = project._branches as Record<string, string>;
        const titles = project._titles as Record<string, string>;

        if (rest.length === 0) {
            return Http.response(this.public(project));
        }
        if (same(rest, ['repository', 'branches'])) {
            const fallback = project.default_branch;

            return Http.response(Object.entries(branches).map(([name, sha]) => ({ name, default: name === fallback, commit: { id: sha } })));
        }
        if ((rest[0] ?? null) === 'repository' && (rest[1] ?? null) === 'commits' && rest[2] !== undefined) {
            const ref = rest.slice(2).join('/');
            const sha = Object.hasOwn(branches, ref) ? branches[ref] : /^[0-9a-f]{40}$/.test(ref) ? ref : null;
            if (sha === null) {
                return Http.response({ message: '404 Commit Not Found' }, 404);
            }

            return Http.response({ id: sha, short_id: sha.slice(0, 8), title: Object.hasOwn(titles, sha) ? titles[sha] : 'Commit ' + sha.slice(0, 7) });
        }
        if (same(rest, ['repository', 'tree'])) {
            const folder = trim(strval(query.path ?? ''), '/');
            // A Map keeps PHP's insertion order even for integer-like names.
            const names = new Map<string, { name: string; type: string }>();
            for (const file of Object.keys(files)) {
                const inside = folder === '' ? file : file.startsWith(folder + '/') ? file.slice(folder.length + 1) : null;
                if (inside !== null) {
                    names.set(inside.split('/')[0], { name: inside.split('/')[0], type: inside.includes('/') ? 'tree' : 'blob' });
                }
            }

            return Http.response([...names.values()]);
        }
        if ((rest[0] ?? null) === 'repository' && (rest[1] ?? null) === 'files' && (rest[3] ?? null) === 'raw') {
            const file = rest[2];

            return Object.hasOwn(files, file) ? Http.response(files[file], 200, { 'Content-Type': 'text/plain' }) : Http.response({ message: '404 File Not Found' }, 404);
        }
        if (same(rest, ['hooks']) && method === 'POST') {
            if (!scopes.includes('api')) {
                return Http.response(
                    { error: 'insufficient_scope', error_description: 'The request requires higher privileges than provided by the access token.', scope: 'api' },
                    403,
                );
            }
            const id = this.nextHook++;
            this.hooks[id] = { id, project_id: project.id, url: body.url ?? null, token: body.token ?? null, push_events: body.push_events ?? null, alert_status: 'executable' };

            return Http.response(FakeGitLab.withoutToken(this.hooks[id]), 201);
        }
        if ((rest[0] ?? null) === 'hooks' && rest[1] !== undefined) {
            const hookId = intval(rest[1]);
            const hook = Object.hasOwn(this.hooks, hookId) ? this.hooks[hookId] : null;
            if (hook === null || hook.project_id !== project.id) {
                return Http.response({ message: '404 Not Found' }, 404);
            }
            if (method === 'DELETE') {
                delete this.hooks[hookId];

                return Http.response(null, 204);
            }

            return Http.response(FakeGitLab.withoutToken(hook));
        }

        return Http.response({ message: '404 Not Found' }, 404);
    }

    private static withoutToken(hook: GitLabHook): Omit<GitLabHook, 'token'> {
        const { token: _token, ...rest } = hook;

        return rest;
    }

    private public(project: Record<string, Json>): Record<string, Json> {
        return Object.fromEntries(Object.entries(project).filter(([k]) => !['_files', '_branches', '_titles'].includes(k)));
    }
}
