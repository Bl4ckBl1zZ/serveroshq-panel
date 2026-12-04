/**
 * App\Support\GitHub\GitHubApp (app/Support/GitHub/GitHubApp.php): ServerOS's GitHub App:
 * its settings, signing in as the app (an RS256 JWT), installation tokens for one repository
 * (read, review or write, cached for 50 minutes), the repository picker's list, branches,
 * webhook signatures and pull requests.
 *
 * enabled() and setting() are async here: a self-hosted panel reads its saved app from the
 * database. Resolve the instance with GitHubApp.make() (app(GitHubApp::class)).
 */
import { createHash, createHmac, createPrivateKey, createSign, timingSafeEqual } from 'node:crypto';
import { sql } from 'kysely';
import { ConnectionException, Http, type PendingRequest, type Response } from '@/server/httpClient';
import { rawurlencode } from '@/server/httpClient/php';
import { Cache } from '@/server/laravel/cache';
import { now } from '@/server/laravel/clock';
import { config } from '@/server/laravel/config';
import { app } from '@/server/laravel/container';
import { __ } from '@/server/laravel/translator';
import { pcre } from '@/server/laravel/validation';
import { blank } from '@/server/laravel/validation/support';
import { Log } from '@/server/log';
import type { GitHubAppSetting } from '@/server/models/GitHubAppSetting';
import type { GitHubInstallation } from '@/server/models/GitHubInstallation';
import type { Workspace } from '@/server/models/Workspace';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { Edition } from '@/server/support/Edition';
import { StoredGitHubApp } from './StoredGitHubApp';

const SETTINGS = ['id', 'slug', 'client_id', 'client_secret', 'private_key'] as const;

const API = 'https://api.github.com';

const TOKEN_TTL_SECONDS = 50 * 60;

type Mode = 'read' | 'review' | 'write';

export interface GitHubRepository {
    name: string;
    url: string;
    private: boolean;
    branch: string;
    pushed: string;
    language: string | null;
}

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

const b64url = (data: Buffer | string): string => Buffer.from(data).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

export class GitHubApp {
    static readonly phpClass = 'App\\Support\\GitHub\\GitHubApp';

    /** app(GitHubApp::class): a test can bind a fake under the PHP class name. */
    static make(): GitHubApp {
        return app.make<GitHubApp>(GitHubApp.phpClass, () => new GitHubApp());
    }

    static async enabled(): Promise<boolean> {
        for (const key of SETTINGS) {
            if (blank(await GitHubApp.setting(key))) return false;
        }
        return true;
    }

    /**
     * One of the app's settings. GITHUB_APP_* in .env decide when they name an app; otherwise a
     * self-hosted install uses the app it saved in Settings.
     */
    static async setting(key: string): Promise<string | null> {
        if (GitHubApp.fromEnvironment() || !Edition.selfHosted()) {
            const value = config(`services.github_app.${key}`);
            if (typeof value === 'boolean') return value ? '1' : '';
            return typeof value === 'string' || typeof value === 'number' ? String(value) : null;
        }

        const stored = await GitHubApp.stored();
        switch (key) {
            case 'id':
                return stored?.app_id ?? null;
            case 'slug':
                return stored?.slug ?? null;
            case 'client_id':
                return stored?.client_id ?? null;
            case 'client_secret':
                return stored?.client_secret ?? null;
            case 'private_key':
                return stored?.private_key ?? null;
            case 'webhook_secret':
                return stored?.webhook_secret ?? null;
            default:
                return null;
        }
    }

    static fromEnvironment(): boolean {
        return !blank(config('services.github_app.id'));
    }

    static stored(): Promise<GitHubAppSetting | null> {
        return StoredGitHubApp.get();
    }

    /** Checks an app ID and private key belong together by signing in as the app, and returns what GitHub says the app is. */
    async describe(id: string, privateKey: string): Promise<{ slug: string; name: string | null; owner: string | null; html_url: string | null } | null> {
        let response: Response;
        try {
            response = await this.client().withToken(await this.jwt(id, privateKey)).get(`${API}/app`);
        } catch (e) {
            if (e instanceof ConnectionException || e instanceof RuntimeException) return null;
            throw e;
        }
        const slug = response.json('slug');
        if (!response.successful() || typeof slug !== 'string' || slug === '' || String(response.json('id') ?? '') !== id) return null;

        const text = (path: string) => (typeof response.json(path) === 'string' ? (response.json(path) as string) : null);
        return { slug, name: text('name'), owner: text('owner.login'), html_url: text('html_url') };
    }

    /** Turns the code GitHub sends back after creating an app from a manifest into the app's settings. */
    async convertManifest(code: string): Promise<Record<string, string | null> | null> {
        if (!/^[A-Za-z0-9_-]{1,100}$/.test(code)) return null;

        let response: Response;
        try {
            // No body at all: post() would send [], which GitHub turns down.
            response = await this.client().send('POST', `${API}/app-manifests/${rawurlencode(code)}/conversions`);
        } catch (e) {
            if (!(e instanceof ConnectionException)) throw e;
            Log.warning('GitHub App manifest conversion: GitHub didn’t answer.', { error: e.message });
            return null;
        }
        const data = response.json();
        if (!response.successful() || !isRecord(data)) {
            Log.warning('GitHub App manifest conversion failed.', { status: response.status(), message: response.json('message') });
            return null;
        }
        for (const required of ['slug', 'client_id', 'client_secret', 'pem']) {
            if (typeof data[required] !== 'string' || data[required] === '') return null;
        }
        if (!Number.isInteger(data.id)) return null;
        const owner = isRecord(data.owner) && typeof data.owner.login === 'string' ? data.owner.login : null;

        return {
            id: String(data.id),
            slug: data.slug as string,
            name: typeof data.name === 'string' ? data.name : null,
            owner,
            html_url: typeof data.html_url === 'string' ? data.html_url : null,
            client_id: data.client_id as string,
            client_secret: data.client_secret as string,
            pem: data.pem as string,
            webhook_secret: typeof data.webhook_secret === 'string' ? data.webhook_secret : null,
        };
    }

    async installUrl(state: string): Promise<string> {
        return `https://github.com/apps/${rawurlencode(await GitHubApp.slug())}/installations/new?state=${rawurlencode(state)}`;
    }

    tokenFor(workspace: Workspace, owner: string, repo: string): Promise<string | null> {
        return this.installationToken(workspace, owner, repo, 'read');
    }

    writeTokenFor(workspace: Workspace, owner: string, repo: string): Promise<string | null> {
        return this.installationToken(workspace, owner, repo, 'write');
    }

    /** Reads a repository's pull requests and their reviews too, when the installation allows it. */
    async reviewTokenFor(workspace: Workspace, owner: string, repo: string): Promise<string | null> {
        return (await this.installationToken(workspace, owner, repo, 'review')) ?? (await this.tokenFor(workspace, owner, repo));
    }

    rest(token: string): PendingRequest {
        return this.client().withToken(token);
    }

    async botIdentity(): Promise<{ name: string; email: string } | null> {
        const slug = String((await GitHubApp.setting('slug')) ?? '');
        if (slug === '') return null;
        const login = `${slug}[bot]`;
        const id = await Cache.rememberForever(`github:bot-id:${slug}`, async () => {
            try {
                const response = await this.client().get(`${API}/users/${rawurlencode(login)}`);
                return response.successful() && Number.isInteger(response.json('id')) ? (response.json('id') as number) : null;
            } catch (e) {
                if (e instanceof ConnectionException) return null;
                throw e;
            }
        });
        if (!Number.isInteger(id)) {
            await Cache.forget(`github:bot-id:${slug}`);
            return null;
        }

        return { name: login, email: `${String(id)}+${login}@users.noreply.github.com` };
    }

    private async installationToken(workspace: Workspace, owner: string, repo: string, mode: Mode): Promise<string | null> {
        if (!(await GitHubApp.enabled())) return null;

        const installations = await workspace.githubInstallations().whereRaw(sql`lower(account_login) = ${owner.toLowerCase()}`).get();
        for (const installation of installations) {
            const token = await this.repositoryToken(installation, repo, mode);
            if (token !== null) return token;
        }

        return null;
    }

    async headCommit(workspace: Workspace, owner: string, repo: string, branch: string): Promise<string | null> {
        const token = await this.tokenFor(workspace, owner, repo);
        const client = token === null ? this.client() : this.client().withToken(token);
        let response: Response;
        try {
            response = await client.get(`${API}/repos/${rawurlencode(owner)}/${rawurlencode(repo)}/commits/${rawurlencode(branch)}`);
        } catch (e) {
            if (e instanceof ConnectionException) return null;
            throw e;
        }
        const sha = response.json('sha');

        return response.successful() && typeof sha === 'string' && /^[0-9a-f]{40}$/.test(sha) ? sha : null;
    }

    /** What went wrong, from GitHub's answer, in words for a person. */
    static failure(response: Response, repo: string): string {
        const message = typeof response.json('message') === 'string' ? (response.json('message') as string) : '';
        if (response.status() === 429 || (response.status() === 403 && (response.header('X-RateLimit-Remaining') === '0' || message.toLowerCase().includes('rate limit')))) {
            return __('GitHub’s rate limit was hit. Try again in a few minutes.');
        }
        switch (response.status()) {
            case 401:
            case 403:
                return __('ServerOS’s GitHub App isn’t allowed to do that in :repo. Check what it can reach in Settings › GitHub.', { repo });
            case 404:
                return __('ServerOS can’t find :repo. It may have been renamed or deleted, or taken out of ServerOS’s GitHub App.', { repo });
            case 409:
                return __(':repo is empty. Add a first commit on GitHub, then try again.', { repo });
            default:
                return __('GitHub answered :status: :message', { status: String(response.status()), message: Array.from(message !== '' ? message : 'no reason given').slice(0, 200).join('') });
        }
    }

    /** Whether a webhook's body carries GitHub's signature with the app's webhook secret. */
    static async signed(body: string | Buffer, signature: string | null | undefined): Promise<boolean> {
        const secret = String((await GitHubApp.setting('webhook_secret')) ?? '');
        if (secret === '' || typeof signature !== 'string' || !signature.startsWith('sha256=')) return false;
        const expected = Buffer.from(`sha256=${createHmac('sha256', secret).update(body).digest('hex')}`);
        const given = Buffer.from(signature);

        return expected.length === given.length && timingSafeEqual(expected, given);
    }

    /**
     * The repositories the workspace's GitHub connections share with ServerOS, most recently
     * pushed first. Kept for a minute when every connection answered.
     */
    async repositoriesFor(workspace: Workspace): Promise<GitHubRepository[]> {
        if (!(await GitHubApp.enabled())) return [];

        const list = (await Cache.remember(GitHubApp.repositoriesKey(workspace.id), 60, () => this.listRepositories(workspace))) as {
            complete: boolean;
            repositories: GitHubRepository[];
        };
        if (!list.complete) await Cache.forget(GitHubApp.repositoriesKey(workspace.id));

        return list.repositories;
    }

    private async listRepositories(workspace: Workspace): Promise<{ complete: boolean; repositories: GitHubRepository[] }> {
        const found = new Map<string, GitHubRepository>();
        let complete = true;
        for (const installation of await workspace.githubInstallations().get()) {
            let repositories: Record<string, unknown>[] | null;
            try {
                const response = await (await this.asApp()).post(`${API}/app/installations/${installation.installation_id}/access_tokens`, { permissions: { metadata: 'read' } });
                if (response.status() === 404) {
                    await installation.delete();
                    continue;
                }
                const token = response.json('token');
                repositories = typeof token === 'string' ? await this.repositories(this.client().withToken(token), `${API}/installation/repositories`) : null;
            } catch (e) {
                if (!(e instanceof ConnectionException)) throw e;
                repositories = null;
            }

            if (repositories === null) {
                complete = false;
                continue;
            }

            for (const repository of repositories) {
                const name = repository.full_name ?? null;
                if (typeof name === 'string' && installation.allows(Math.trunc(Number(repository.id ?? 0)) || 0)) {
                    found.set(name, {
                        name,
                        url: `https://github.com/${name}`,
                        private: (repository.private ?? false) === true,
                        branch: String(repository.default_branch ?? ''),
                        pushed: String(repository.pushed_at ?? ''),
                        language: typeof repository.language === 'string' ? repository.language : null,
                    });
                }
            }
        }

        const repositories = [...found.values()].sort((a, b) => Buffer.compare(Buffer.from(b.pushed), Buffer.from(a.pushed)));

        return { complete, repositories };
    }

    static repositoriesKey(workspaceId: number): string {
        return `github:repositories:${workspaceId}`;
    }

    /**
     * A repository's branches, with the workspace's token when it's connected. Otherwise the
     * operator's token is used, but only for a public repository.
     */
    async branchesFor(workspace: Workspace, owner: string, repo: string): Promise<string[] | null> {
        const path = `${API}/repos/${rawurlencode(owner)}/${rawurlencode(repo)}`;
        const token = await this.tokenFor(workspace, owner, repo);
        const shared = token === null && !blank(config('services.github.token'));
        let client = this.client();
        if (token !== null || shared) client = client.withToken(String(token ?? config('services.github.token')));

        try {
            if (shared) {
                const repository = (await client.get(path)).json();
                if (!isRecord(repository) || (repository.private ?? null) !== false || !((repository.private ?? false) === false && (repository.visibility ?? 'public') === 'public')) {
                    return null;
                }
            }

            const names: string[] = [];
            // Up to 500 branches; the dialog adds the current one if it's past that.
            for (let page = 1; page <= 5; page++) {
                const response = await client.get(`${path}/branches`, { per_page: 100, page });
                const branches = response.json();
                if (!response.successful() || !Array.isArray(branches)) {
                    return names.length === 0 ? null : names;
                }
                for (const branch of branches) {
                    if (isRecord(branch) && typeof branch.name === 'string') names.push(branch.name);
                }
                if (branches.length < 100) break;
            }

            return names;
        } catch (e) {
            if (e instanceof ConnectionException) return null;
            throw e;
        }
    }

    /**
     * Commits files on a new branch from `base` and opens a pull request into `into`.
     * (Added by projects-code: the Code area's pull request.)
     */
    async openPullRequest(
        token: string,
        owner: string,
        repo: string,
        base: string,
        into: string,
        branch: string,
        files: { path: string; mode: string; content: string | null }[],
        message: string,
        title: string,
        body: string,
    ): Promise<string> {
        const api = `${API}/repos/${rawurlencode(owner)}/${rawurlencode(repo)}`;
        const send = async (method: 'GET' | 'POST', path: string, data: Record<string, unknown> = {}): Promise<Record<string, unknown>> => {
            const client = this.client().timeout(30).withToken(token);
            let response: Response;
            try {
                response = method === 'GET' ? await client.get(api + path) : await client.post(api + path, data);
            } catch (e) {
                if (e instanceof ConnectionException) throw new RuntimeException('GitHub didn’t answer, so no pull request was opened.');
                throw e;
            }
            const json = response.json();
            if (!response.successful() || json === null || typeof json !== 'object') {
                const reason = response.json('message') ?? 'no reason given';
                throw new RuntimeException(`GitHub answered ${response.status()}: ${Array.from(String(reason)).slice(0, 200).join('')}`);
            }

            return json as Record<string, unknown>;
        };
        const sha = (value: Record<string, unknown>, ...path: string[]): unknown => path.reduce<unknown>((at, key) => (isRecord(at) ? at[key] : undefined), value) ?? null;

        const tree = sha(await send('GET', `/git/commits/${base}`), 'tree', 'sha');
        const entries: Record<string, unknown>[] = [];
        for (const file of files) {
            const blob = file.content === null ? null : sha(await send('POST', '/git/blobs', { content: file.content, encoding: 'base64' }), 'sha');
            entries.push({ path: file.path, mode: file.mode, type: 'blob', sha: blob });
        }
        const newTree = sha(await send('POST', '/git/trees', { base_tree: tree, tree: entries }), 'sha');
        const commit = sha(await send('POST', '/git/commits', { message, tree: newTree, parents: [base] }), 'sha');
        await send('POST', '/git/refs', { ref: `refs/heads/${branch}`, sha: commit });
        const url = sha(await send('POST', '/pulls', { title, head: branch, base: into, body }), 'html_url');
        if (typeof url !== 'string' || !/^https:\/\/github\.com\/\S+\/pull\/\d+$/.test(url)) {
            throw new RuntimeException('GitHub opened the pull request but didn’t say where.');
        }

        return url;
    }

    /**
     * Writes files to a branch and keeps one pull request from it open. The branch starts from
     * the default branch, later runs commit on top of it, and nothing is committed when no file
     * changed. Files on the branch that match `prune` (a PHP regex) and aren't in `files` are
     * deleted. (Added by projects-code.)
     */
    async syncPullRequest(
        token: string,
        owner: string,
        repo: string,
        branch: string,
        files: Record<string, string>,
        prune: string | RegExp | null,
        message: string,
        title: string,
        body: string,
    ): Promise<{ state: 'opened' | 'updated' | 'current' | 'unchanged'; number: number | null; url: string | null; base: string }> {
        const api = `${API}/repos/${rawurlencode(owner)}/${rawurlencode(repo)}`;
        const name = `${owner}/${repo}`;
        const send = async (method: 'GET' | 'POST' | 'PATCH', path: string, data: Record<string, unknown> = {}, allow: number[] = []): Promise<unknown> => {
            const client = this.client().timeout(30).withToken(token);
            let response: Response;
            try {
                response = method === 'GET' ? await client.get(api + path, data) : method === 'PATCH' ? await client.patch(api + path, data) : await client.post(api + path, data);
            } catch (e) {
                if (e instanceof ConnectionException) throw new RuntimeException(__('GitHub didn’t answer. Try again in a minute.'));
                throw e;
            }
            if (allow.includes(response.status())) return null;
            const json = response.json();
            if (!response.successful() || json === null || typeof json !== 'object') {
                throw new RuntimeException(GitHubApp.failure(response, name));
            }

            return json;
        };
        const dig = (value: unknown, ...path: (string | number)[]): unknown =>
            path.reduce<unknown>((at, key) => (at !== null && typeof at === 'object' ? (at as Record<string, unknown>)[key] : undefined), value) ?? null;
        const ref = (value: string): string => value.split('/').map(rawurlencode).join('/');

        const defaultBranch = String(dig(await send('GET', ''), 'default_branch') ?? '');
        if (defaultBranch.toLowerCase() === branch.toLowerCase()) {
            throw new RuntimeException(__(':branch is the default branch of :repo. Pick another branch, so the files go in through a pull request.', { branch, repo: name }));
        }
        const found = dig(await send('GET', `/git/ref/heads/${ref(branch)}`, {}, [404]), 'object', 'sha');
        const existing = typeof found === 'string' ? found : null;
        const base = existing ?? (defaultBranch === '' ? null : dig(await send('GET', `/git/ref/heads/${ref(defaultBranch)}`, {}, [404, 409]), 'object', 'sha'));
        if (typeof base !== 'string') {
            throw new RuntimeException(__(':repo is empty. Add a first commit on GitHub, then try again.', { repo: name }));
        }
        const tree = dig(await send('GET', `/git/commits/${base}`), 'tree', 'sha');
        const current = new Map<string, string>();
        const listed = dig(await send('GET', `/git/trees/${String(tree ?? '')}`, { recursive: '1' }), 'tree');
        for (const entry of Array.isArray(listed) ? listed : isRecord(listed) ? Object.values(listed) : []) {
            if (isRecord(entry) && entry.type === 'blob' && typeof entry.path === 'string') current.set(entry.path, String(entry.sha ?? ''));
        }

        const entries: Record<string, unknown>[] = [];
        for (const [path, content] of Object.entries(files)) {
            const bytes = Buffer.from(content, 'utf8');
            const blobSha = createHash('sha1').update(Buffer.concat([Buffer.from(`blob ${bytes.length}\0`), bytes])).digest('hex');
            if ((current.get(path) ?? null) !== blobSha) {
                const blob = dig(await send('POST', '/git/blobs', { content: bytes.toString('base64'), encoding: 'base64' }), 'sha');
                entries.push({ path, mode: '100644', type: 'blob', sha: blob });
            }
        }
        const pruning = prune === null ? null : typeof prune === 'string' ? pcre(prune) : prune;
        for (const path of current.keys()) {
            if (pruning !== null && !Object.prototype.hasOwnProperty.call(files, path) && pruning.test(path)) {
                entries.push({ path, mode: '100644', type: 'blob', sha: null });
            }
        }
        if (entries.length > 0) {
            const newTree = dig(await send('POST', '/git/trees', { base_tree: tree, tree: entries }), 'sha');
            const commit = dig(await send('POST', '/git/commits', { message, tree: newTree, parents: [base] }), 'sha');
            if (existing === null) await send('POST', '/git/refs', { ref: `refs/heads/${branch}`, sha: commit });
            else await send('PATCH', `/git/refs/heads/${ref(branch)}`, { sha: commit, force: false });
        }

        const open = (await send('GET', '/pulls', { head: `${owner}:${branch}`, state: 'open', per_page: 1 })) ?? [];
        let pull = isRecord(dig(open, 0)) ? (dig(open, 0) as Record<string, unknown>) : null;
        let state: 'opened' | 'updated' | 'current' | 'unchanged' = entries.length === 0 ? 'current' : 'updated';
        if (pull === null) {
            pull =
                entries.length === 0 && existing === null
                    ? null
                    : ((await send('POST', '/pulls', { title, head: branch, base: defaultBranch, body }, [422])) as Record<string, unknown> | null);
            state = pull === null ? 'unchanged' : 'opened';
        }
        const url = pull?.html_url ?? null;
        if (pull !== null && (typeof url !== 'string' || !/^https:\/\/github\.com\/\S+\/pull\/\d+$/.test(url) || !Number.isInteger(pull.number))) {
            throw new RuntimeException(__('GitHub opened the pull request but didn’t say where.'));
        }

        return { state, number: (pull?.number as number | undefined) ?? null, url: (url as string | null) ?? null, base: defaultBranch };
    }

    /**
     * Whether the person who installed the app (signed in with `code`) manages the installation:
     * the account itself, an organisation admin, or an admin of every repository it shares.
     * (Added by projects-code: GitHubConnectionController::setup.)
     */
    async confirmInstaller(code: string, installationId: number): Promise<{ login: string; type: string | null; repository_ids: number[] | null } | null> {
        try {
            const token = (
                await Http.timeout(10)
                    .acceptJson()
                    .post('https://github.com/login/oauth/access_token', {
                        client_id: await GitHubApp.setting('client_id'),
                        client_secret: await GitHubApp.setting('client_secret'),
                        code,
                    })
            ).json('access_token');
            if (typeof token !== 'string' || token === '') return null;

            const account = (await this.installation(installationId))?.account ?? null;
            if (!isRecord(account) || typeof account.login !== 'string') return null;
            const login = account.login;
            const type = typeof account.type === 'string' ? account.type : null;
            const user = () => this.client().withToken(token);

            if (type === 'User') {
                const id = (await user().get(`${API}/user`)).json('id');

                return Number.isInteger(id) && id === (account.id ?? null) ? { login, type, repository_ids: null } : null;
            }

            const membership = await user().get(`${API}/user/memberships/orgs/${rawurlencode(login)}`);
            if (membership.successful() && membership.json('state') === 'active' && membership.json('role') === 'admin') {
                return { login, type, repository_ids: null };
            }

            const repositories = await this.repositoriesAdministered(user(), installationId);

            return repositories === null ? null : { login, type, repository_ids: repositories };
        } catch (e) {
            if (e instanceof ConnectionException) return null;
            throw e;
        }
    }

    private async repositoriesAdministered(user: PendingRequest, installationId: number): Promise<number[] | null> {
        const theirs = await this.repositories(user, `${API}/user/installations/${installationId}/repositories`);
        const token = (await (await this.asApp()).post(`${API}/app/installations/${installationId}/access_tokens`, { permissions: { metadata: 'read' } })).json('token');
        const all = typeof token === 'string' ? await this.repositories(this.client().withToken(token), `${API}/installation/repositories`) : null;
        if (theirs === null || all === null || all.length === 0) return null;

        const administered = theirs
            .filter((repository) => isRecord(repository.permissions) && repository.permissions.admin === true)
            .map((repository) => Math.trunc(Number(repository.id ?? 0)) || 0);
        const ids = [...new Set(all.map((repository) => Math.trunc(Number(repository.id ?? 0)) || 0))].sort((a, b) => a - b);

        return ids.every((id) => id > 0 && administered.includes(id)) ? ids : null;
    }

    static connected(workspace: Workspace, owner: string): Promise<boolean> {
        return workspace.githubInstallations().whereRaw(sql`lower(account_login) = ${owner.toLowerCase()}`).exists();
    }

    async installation(id: number): Promise<Record<string, unknown> | null> {
        const response = await (await this.asApp()).get(`${API}/app/installations/${id}`);

        return response.successful() && isRecord(response.json()) ? (response.json() as Record<string, unknown>) : null;
    }

    private async repositories(client: PendingRequest, url: string): Promise<Record<string, unknown>[] | null> {
        const all: Record<string, unknown>[] = [];
        for (let page = 1; page <= 10; page++) {
            const response = await client.get(url, { per_page: 100, page });
            const repositories = response.json('repositories');
            if (!response.successful() || !Array.isArray(repositories)) return null;
            for (const repository of repositories) {
                if (isRecord(repository)) all.push(repository);
            }
            if (repositories.length < 100) return all;
        }

        return null;
    }

    private async repositoryToken(installation: GitHubInstallation, repo: string, mode: Mode = 'read'): Promise<string | null> {
        const write = mode === 'write';
        const key = `github:token:${mode === 'review' ? 'review:' : ''}${installation.id}:${repo.toLowerCase()}`;
        const cached = write ? null : await Cache.get(key);
        if (typeof cached === 'string') return cached;

        let response: Response;
        try {
            response = await (await this.asApp()).post(`${API}/app/installations/${installation.installation_id}/access_tokens`, {
                repositories: [repo],
                permissions:
                    mode === 'write'
                        ? { contents: 'write', pull_requests: 'write', metadata: 'read' }
                        : mode === 'review'
                          ? { contents: 'read', pull_requests: 'read', metadata: 'read' }
                          : { contents: 'read', metadata: 'read' },
            });
        } catch (e) {
            if (e instanceof ConnectionException) return null;
            throw e;
        }

        if (response.status() === 404) {
            await installation.delete();
            return null;
        }

        const token = response.json('token');
        if (!response.successful() || typeof token !== 'string' || !GitHubApp.grantsOnly(installation, response.json('repositories'))) return null;
        if (!write) await Cache.put(key, token, TOKEN_TTL_SECONDS);

        return token;
    }

    private static grantsOnly(installation: GitHubInstallation, repositories: unknown): boolean {
        if (installation.repository_ids === null || installation.repository_ids === undefined) return true;
        if (!Array.isArray(repositories) || repositories.length === 0) return false;

        return repositories.every((repository) => isRecord(repository) && installation.allows(Math.trunc(Number(repository.id ?? 0)) || 0));
    }

    private async asApp(): Promise<PendingRequest> {
        return this.client().withToken(await this.jwt());
    }

    private client(): PendingRequest {
        return Http.timeout(10).withHeaders({
            Accept: 'application/vnd.github+json',
            'X-GitHub-Api-Version': '2022-11-28',
            'User-Agent': 'ServerOS',
        });
    }

    private async jwt(id: string | null = null, privateKey: string | null = null): Promise<string> {
        let key;
        try {
            key = createPrivateKey(GitHubApp.readKey(privateKey ?? String((await GitHubApp.setting('private_key')) ?? '')));
        } catch {
            throw new RuntimeException('GITHUB_APP_PRIVATE_KEY isn’t a valid private key.');
        }

        const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
        const payload = b64url(
            JSON.stringify({
                iat: now().subMinutes(1).getTimestamp(),
                exp: now().addMinutes(9).getTimestamp(),
                iss: id ?? String((await GitHubApp.setting('id')) ?? ''),
            }),
        );
        const signature = createSign('RSA-SHA256').update(`${header}.${payload}`).sign(key);

        return `${header}.${payload}.${b64url(signature)}`;
    }

    private static async slug(): Promise<string> {
        const slug = String((await GitHubApp.setting('slug')) ?? '').replace(/^[ /\t\n]+|[ /\t\n]+$/g, '');

        return slug.includes('/') ? slug.slice(slug.lastIndexOf('/') + 1) : slug;
    }

    /** A PEM key as GitHub gives it, base64 of one, or one with \n for line breaks. */
    static readKey(key: string): string {
        key = key.trim();
        if (!key.includes('-----BEGIN')) {
            key = /^[A-Za-z0-9+/]*={0,2}$/.test(key.replace(/\s/g, '')) ? Buffer.from(key, 'base64').toString('utf8') : '';
        }

        return key.replaceAll('\\n', '\n');
    }
}
