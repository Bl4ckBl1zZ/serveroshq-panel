/**
 * App\Support\Integrations\GitLab\GitLabRepositories: the GitLab accounts a workspace
 * connected, as a place to deploy code from: their projects for the deploy dialog, the
 * account to clone a project's address with, its branches and its commit messages.
 */
import { Cache } from '@/server/laravel/cache';
import { now } from '@/server/laravel/clock';
import { Str } from '@/server/laravel/str';
import { Integration } from '@/server/models/Integration';
import { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { IntegrationFailed } from '../IntegrationFailed';
import { GitLabClient } from './GitLabClient';

const PATH = /^[A-Za-z0-9_.][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_.][A-Za-z0-9_.-]*){1,20}$/;

export interface GitLabProject {
    name: string;
    url: string;
    private: boolean;
    visibility: string;
    branch: string;
    pushed: string;
    language: null;
    provider: string;
}

export interface GitLabAccountRow {
    id: number;
    login: string;
    label: string;
    host: string;
    connectedBy: string | null;
    error: string | null;
}

const str = (value: unknown): string | null => (typeof value === 'string' ? value : null);

export class GitLabRepositories {
    static readonly phpClass = 'App\\Support\\Integrations\\GitLab\\GitLabRepositories';
    static readonly PROVIDER = 'gitlab';

    async accounts(workspace: Workspace): Promise<Integration[]> {
        const list = await workspace.integrations().where('provider', GitLabRepositories.PROVIDER).orderBy('created_at').orderBy('id').get();

        // Collection::sortBy is stable here: connected accounts first, in the order above.
        return [...list].sort((a, b) => (a.status === Integration.CONNECTED ? 0 : 1) - (b.status === Integration.CONNECTED ? 0 : 1));
    }

    static instanceOf(integration: Integration): string {
        return GitLabClient.normalise(integration.credential('url')) ?? GitLabClient.GITLAB_COM;
    }

    static client(integration: Integration): GitLabClient {
        return new GitLabClient(GitLabRepositories.instanceOf(integration), integration.credential('token'));
    }

    /**
     * A project address on an instance, split into the project's path and what follows
     * /-/tree/ or /tree/ (a branch and folder), or null when the address isn't on that instance.
     */
    static parse(instance: string, url: string | null | undefined): { path: string; tree: string | null } | null {
        url = String(url ?? '').trim();
        const base = instance.toLowerCase() + '/';
        if (!url.toLowerCase().startsWith(base)) return null;
        let rest = url.slice(base.length).replace(/[?#][\s\S]*$/, '');
        let tree: string | null = null;
        for (const marker of ['/-/tree/', '/tree/']) {
            const at = rest.indexOf(marker);
            if (at !== -1) {
                const after = rest.slice(at + marker.length).replace(/^\/+|\/+$/g, '');
                rest = rest.slice(0, at);
                tree = after === '' ? null : after;
                break;
            }
        }
        rest = rest.replace(/(?:\.git)?\/*$/, '');
        if (!PATH.test(rest) || rest.includes('..') || rest.includes('/-')) return null;

        return { path: rest, tree };
    }

    /** The project's path, lowercased, when the address is a project on this instance. */
    static pathOn(instance: string, url: string | null | undefined): string | null {
        const parsed = GitLabRepositories.parse(instance, url);

        return parsed === null || parsed.tree !== null ? null : parsed.path.toLowerCase();
    }

    /**
     * The connected account a project address belongs to, and the project's path. With
     * several accounts on one instance, the first that can see the project wins.
     */
    async find(workspace: Workspace, url: string | null | undefined): Promise<[Integration, string] | null> {
        if (typeof url !== 'string' || !url.toLowerCase().startsWith('https://')) return null;
        const candidates: [Integration, string][] = [];
        for (const integration of await this.accounts(workspace)) {
            const parsed = GitLabRepositories.parse(GitLabRepositories.instanceOf(integration), url);
            if (parsed !== null) candidates.push([integration, parsed.path]);
        }
        if (candidates.length <= 1) return candidates[0] ?? null;
        for (const [integration, path] of candidates) {
            if (await this.canSee(integration, path)) return [integration, path];
        }

        return candidates[0];
    }

    /** Whether the address is a project on the instance of one of the workspace's GitLab accounts, without asking GitLab. */
    async onConnectedInstance(workspace: Workspace, url: unknown): Promise<boolean> {
        if (typeof url !== 'string') return false;

        return (await this.accounts(workspace)).some((integration) => GitLabRepositories.parse(GitLabRepositories.instanceOf(integration), url) !== null);
    }

    private async canSee(integration: Integration, path: string): Promise<boolean> {
        const key = `gitlab:sees:${integration.id}:${path.toLowerCase()}`;
        const known = await Cache.get(key);
        if (typeof known === 'boolean') return known;
        let seen: boolean;
        try {
            const found = await GitLabRepositories.client(integration).get(GitLabClient.project(path));
            seen = found.id !== undefined && found.id !== null;
        } catch (e) {
            if (!(e instanceof IntegrationFailed)) throw e;
            seen = false;
        }
        await Cache.put(key, seen, now().addMinutes(10));

        return seen;
    }

    /** Every connected account's projects, most recently active first, for picking one to deploy. Each account's list is kept for a minute. */
    async listFor(workspace: Workspace): Promise<{ accounts: GitLabAccountRow[]; repositories: (GitLabProject & { account: number })[] }> {
        const accounts = await this.accounts(workspace);
        const ids = accounts.map((a) => a.created_by).filter((id): id is number => id !== null && id !== undefined && id !== 0);
        const people = ids.length === 0 ? {} : await User.query().whereIn('id', ids).pluck<string>('name', 'id');
        const out: GitLabAccountRow[] = [];
        const repositories: (GitLabProject & { account: number })[] = [];

        for (const integration of accounts) {
            let error: string | null = null;
            try {
                for (const project of await this.projects(integration)) {
                    repositories.push({ ...project, account: integration.id });
                }
            } catch (e) {
                if (!(e instanceof IntegrationFailed)) throw e;
                error = e.message;
                await GitLabRepositories.failed(integration, e);
            }
            const meta = (integration.meta ?? {}) as Record<string, unknown>;
            out.push({
                id: integration.id,
                login: String(meta.username ?? integration.label),
                label: integration.label,
                host: GitLabClient.host(GitLabRepositories.instanceOf(integration)),
                connectedBy: (people as Record<string, string>)[String(integration.created_by)] ?? null,
                error,
            });
        }
        repositories.sort((a, b) => (a.pushed === b.pushed ? 0 : a.pushed < b.pushed ? 1 : -1));

        return { accounts: out, repositories };
    }

    /** @throws IntegrationFailed */
    async projects(integration: Integration): Promise<GitLabProject[]> {
        return Cache.remember<GitLabProject[]>(`gitlab:projects:${integration.id}`, 60, () => this.fetchProjects(integration));
    }

    private async fetchProjects(integration: Integration): Promise<GitLabProject[]> {
        const instance = GitLabRepositories.instanceOf(integration);
        const list: GitLabProject[] = [];
        const projects = await GitLabRepositories.client(integration).all('projects', {
            membership: 'true',
            archived: 'false',
            min_access_level: 20,
            order_by: 'last_activity_at',
            sort: 'desc',
        });
        for (const project of projects) {
            const path = project.path_with_namespace;
            if (typeof path !== 'string' || project.empty_repo === true || GitLabRepositories.parse(instance, instance + '/' + path) === null) continue;
            const visibility = ['public', 'internal', 'private'].includes(project.visibility as string) ? String(project.visibility) : 'private';
            list.push({
                name: path,
                url: instance + '/' + path,
                private: visibility !== 'public',
                visibility,
                branch: str(project.default_branch) ?? '',
                pushed: str(project.last_activity_at) ?? '',
                language: null,
                provider: GitLabRepositories.PROVIDER,
            });
        }

        return list;
    }

    static async forget(integration: Integration): Promise<void> {
        await Cache.forget(`gitlab:projects:${integration.id}`);
    }

    /** A project's branches, default first, up to five hundred. @throws IntegrationFailed */
    async branches(integration: Integration, path: string): Promise<string[]> {
        const names: string[] = [];
        let fallback: string | null = null;
        for (const branch of await GitLabRepositories.client(integration).all(GitLabClient.project(path) + '/repository/branches')) {
            if (typeof branch.name === 'string') {
                if (branch.default === true) fallback = branch.name;
                else names.push(branch.name);
            }
        }

        return fallback === null ? names : [fallback, ...names];
    }

    /** The first line of each commit's message. A commit never changes, so an answer is kept for good; a miss is tried again after an hour. */
    async commitMessages(workspace: Workspace, url: string, commits: string[]): Promise<Record<string, string>> {
        const found = await this.find(workspace, url);
        if (found === null) return {};
        const [integration, path] = found;
        const name = GitLabClient.host(GitLabRepositories.instanceOf(integration)) + '/' + path.toLowerCase();
        const client = GitLabRepositories.client(integration);
        const messages: Record<string, string> = {};

        for (const commit of [...new Set(commits)]) {
            if (!/^[0-9a-f]{7,40}$/.test(commit)) continue;
            const key = `gitlab:commit-message:${name}:${commit}`;
            let known: unknown = await Cache.get(key);
            if (typeof known !== 'string') {
                try {
                    const title = (await client.get(GitLabClient.project(path) + '/repository/commits/' + commit)).title;
                    known = typeof title === 'string' ? Str.limit(title.trim(), 120) : null;
                } catch (e) {
                    if (!(e instanceof IntegrationFailed)) throw e;
                    if (e.reason !== IntegrationFailed.NOT_FOUND) return messages;
                    known = null;
                }
                if (known === null) await Cache.put(key, '', now().addHour());
                else await Cache.forever(key, known as string);
            }
            if (typeof known === 'string' && known !== '') messages[commit] = known;
        }

        return messages;
    }

    static async failed(integration: Integration, e: IntegrationFailed): Promise<void> {
        if (!e.refusedCredentials()) return;
        await integration.forceFill({ status: Integration.FAILING, last_checked_at: now(), last_error: e.message }).save();
    }
}
