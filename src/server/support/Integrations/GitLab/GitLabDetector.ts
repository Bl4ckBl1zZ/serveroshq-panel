/**
 * App\Support\Integrations\GitLab\GitLabDetector: looks at a GitLab project the way
 * RepositoryDetector looks at a GitHub repository: the branch's commit, the files at the
 * root (or in a folder) and the manifests among them. Private projects are read with the
 * workspace's GitLab account; public gitlab.com ones work without one.
 */
import { app } from '@/server/laravel/container';
import { __ } from '@/server/laravel/translator';
import { ValidationException } from '@/server/laravel/validation';
import type { Integration } from '@/server/models/Integration';
import type { Workspace } from '@/server/models/Workspace';
import { pregMatch } from '@/server/support/Deploys/php';
import type { RepositoryDetector } from '@/server/support/ServiceTemplates/RepositoryDetector';
import { rawurlencode } from '../cloud';
import { IntegrationFailed } from '../IntegrationFailed';
import { GitLabClient } from './GitLabClient';
import { GitLabRepositories } from './GitLabRepositories';

const OWNER = 'App\\Support\\Integrations\\GitLab\\GitLabDetector';

type Source = [string, Integration | null, string, string | null];

function t(text: string, replace: Record<string, string | number> = {}): string {
    return __(text, replace);
}

export class GitLabDetector {
    static readonly phpClass = OWNER;

    constructor(private readonly repositories: GitLabRepositories = app.bound(GitLabRepositories.phpClass) ? app.make<GitLabRepositories>(GitLabRepositories.phpClass) : new GitLabRepositories()) {}

    static make(): GitLabDetector {
        return app.bound(OWNER) ? app.make<GitLabDetector>(OWNER) : new GitLabDetector();
    }

    /** Whether the address is a GitLab project this detector should look at. */
    async handles(url: string, workspace: Workspace | null): Promise<boolean> {
        return (await this.source(url, workspace)) !== null;
    }

    /** instance, account, path, tree */
    private async source(url: string, workspace: Workspace | null): Promise<Source | null> {
        url = url.trim();
        if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
        url = url.replace(/^http:\/\//i, 'https://');
        const found = workspace === null ? null : await this.repositories.find(workspace, url);
        if (found !== null) {
            const instance = GitLabRepositories.instanceOf(found[0]);
            const parsed = GitLabRepositories.parse(instance, url);

            return parsed === null ? null : [instance, found[0], parsed.path, parsed.tree];
        }
        const parsed = GitLabRepositories.parse(GitLabClient.GITLAB_COM, url.replace(/^https:\/\/www\.gitlab\.com\//i, GitLabClient.GITLAB_COM + '/'));

        return parsed === null ? null : [GitLabClient.GITLAB_COM, null, parsed.path, parsed.tree];
    }

    async detect(detector: RepositoryDetector, url: string, workspace: Workspace | null): Promise<Record<string, unknown>> {
        const source = await this.source(url, workspace);
        if (source === null) throw ValidationException.withMessages({ repository: t('Paste a GitLab project’s address, like https://gitlab.com/you/app.') });
        const [instance, integration] = source;
        const tree = source[3];
        let path = source[2];
        const client = integration === null ? new GitLabClient(instance, '') : GitLabRepositories.client(integration);
        let project = GitLabClient.project(path);
        let branch: string;
        let baseDir: string | null;
        let sha: string;
        const files: string[] = [];
        const contents: Record<string, string | null> = {};
        const { RepositoryDetector } = await import('@/server/support/ServiceTemplates/RepositoryDetector');

        try {
            const found = await client.get(project);
            if (Object.keys(found).length === 0 || (integration === null && found.visibility !== 'public')) {
                throw new IntegrationFailed('', IntegrationFailed.NOT_FOUND, 404);
            }
            if (found.empty_repo === true) {
                throw ValidationException.withMessages({ repository: t(':project has no commits yet. Push some code to it first.', { project: path }) });
            }
            path = typeof found.path_with_namespace === 'string' ? found.path_with_namespace : path;
            project = GitLabClient.project(path);
            [branch, baseDir, sha] = await this.branchAndFolder(client, project, tree, String(found.default_branch ?? 'main'), RepositoryDetector.BASE_DIR_PATTERN);

            const query: Record<string, unknown> = { ref: sha };
            if (baseDir !== null) query.path = baseDir;
            for (const entry of await client.all(project + '/repository/tree', query, 3)) {
                if (typeof entry.name === 'string') files.push(entry.name);
            }
            if (baseDir !== null && files.length === 0) {
                throw ValidationException.withMessages({ repository: t('Couldn’t find the folder :folder on the :branch branch.', { folder: baseDir, branch }) });
            }

            for (const manifest of RepositoryDetector.MANIFESTS) {
                if (files.includes(manifest)) {
                    const file = baseDir === null ? manifest : `${baseDir}/${manifest}`;
                    contents[manifest] = await client.raw(project + '/repository/files/' + rawurlencode(file) + '/raw', { ref: sha });
                }
            }
        } catch (e) {
            if (!(e instanceof IntegrationFailed)) throw e;
            let message: string;
            if (e.reason === IntegrationFailed.NOT_FOUND && integration === null) {
                message = t('That project doesn’t exist, or it’s private. To deploy private GitLab projects, connect GitLab in Integrations.');
            } else if (e.reason === IntegrationFailed.NOT_FOUND) {
                message = t('That project doesn’t exist, or :account can’t see it.', { account: integration!.label });
            } else {
                message = e.message;
            }
            throw ValidationException.withMessages({ repository: message });
        }

        const match = detector.match(files, contents) as (Record<string, unknown> & { composeFile?: string }) | null;
        if (match !== null && baseDir !== null && match.composeFile !== undefined && match.composeFile !== null) {
            match.composeFile = `${baseDir}/${match.composeFile}`;
        }

        return {
            detected: match !== null,
            template: match?.template ?? null,
            framework: match?.framework ?? null,
            type: match?.type ?? null,
            repo: `${instance}/${path}.git`,
            branch,
            commit: sha,
            baseDir,
            reasons: match?.reasons ?? [],
            php: match?.php ?? null,
            healthPath: match?.healthPath ?? null,
            composeFile: match?.composeFile ?? null,
            composePort: match?.composePort ?? null,
        };
    }

    /**
     * The branch and folder a tree address points at: branch names can have slashes, so the
     * shortest prefix GitLab knows as a ref wins. @throws IntegrationFailed
     */
    private async branchAndFolder(client: GitLabClient, project: string, tree: string | null, fallback: string, baseDirPattern: string): Promise<[string, string | null, string]> {
        const parts = tree === null ? [] : tree.split('/').filter((p) => p !== '');
        const candidates: [string, string][] = parts.length === 0 ? [[fallback, '']] : [];
        for (let i = 1; i <= Math.min(parts.length, 4); i++) {
            candidates.push([parts.slice(0, i).join('/'), parts.slice(i).join('/')]);
        }

        for (const [branch, folder] of candidates) {
            let sha: unknown;
            try {
                sha = (await client.get(project + '/repository/commits/' + rawurlencode(branch))).id ?? null;
            } catch (e) {
                if (e instanceof IntegrationFailed && e.reason === IntegrationFailed.NOT_FOUND) continue;
                throw e;
            }
            if (typeof sha !== 'string' || !/^[0-9a-f]{40}$/.test(sha)) continue;
            if (folder !== '' && !pregMatch(baseDirPattern, folder)) {
                throw ValidationException.withMessages({ repository: t(':folder isn’t a folder ServerOS can build from.', { folder }) });
            }

            return [branch, folder === '' ? null : folder, sha];
        }

        throw ValidationException.withMessages({ repository: t('Couldn’t find the :branch branch.', { branch: candidates[0]?.[0] ?? fallback }) });
    }
}
