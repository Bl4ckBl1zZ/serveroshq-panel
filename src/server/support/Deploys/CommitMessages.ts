/**
 * App\Support\Deploys\CommitMessages (app/Support/Deploys/CommitMessages.php): the first line of
 * each deployed commit's message, read from GitHub through the workspace's GitHub App, or from
 * a connected GitLab account. A commit never changes, so an answer is kept for good; a miss is
 * tried again after an hour.
 */
import { ConnectionException } from '@/server/httpClient';
import { Cache } from '@/server/laravel/cache';
import { app } from '@/server/laravel/container';
import type { Workspace } from '@/server/models/Workspace';
import { GitHubApp } from '@/server/support/GitHub/GitHubApp';
import { GitLabRepositories } from '@/server/support/Integrations/GitLab/GitLabRepositories';
import { DeployOnPush } from './DeployOnPush';
import { rawurlencode } from './php';

const API = 'https://api.github.com';

export const CommitMessages = {
    /** By commit. */
    async for(workspace: Workspace, repo: string | null, commits: string[]): Promise<Record<string, string>> {
        const name = DeployOnPush.repoName(repo);
        if (name === null) {
            return typeof repo === 'string'
                ? app.make<GitLabRepositories>('App\\Support\\Integrations\\GitLab\\GitLabRepositories', () => new GitLabRepositories()).commitMessages(workspace, repo, commits)
                : {};
        }
        const [owner, project] = name.split('/', 2);
        let token: string | null | false = false;
        const messages: Record<string, string> = {};

        for (const commit of [...new Set(commits)]) {
            if (!/^[0-9a-f]{7,40}$/.test(commit)) continue;
            const key = `github:commit-message:${name}:${commit}`;
            let known = await Cache.get(key);
            if (typeof known !== 'string') {
                token = token === false ? await GitHubApp.make().tokenFor(workspace, owner, project) : token;
                if (token === null) return messages;
                known = await fetch(token, owner, project, commit);
                if (known === null) await Cache.put(key, '', 3600);
                else await Cache.forever(key, known);
            }
            if (typeof known === 'string' && known !== '') messages[commit] = known;
        }

        return messages;
    },
};

async function fetch(token: string, owner: string, repo: string, commit: string): Promise<string | null> {
    let response;
    try {
        response = await GitHubApp.make()
            .rest(token)
            .get(`${API}/repos/${rawurlencode(owner)}/${rawurlencode(repo)}/commits/${rawurlencode(commit)}`);
    } catch (e) {
        if (e instanceof ConnectionException) return null;
        throw e;
    }
    const message = response.json('commit.message');
    if (!response.successful() || typeof message !== 'string') return null;

    // str($message)->before("\n")->trim()->limit(120)
    const line = message.split('\n')[0].trim();
    const chars = [...line];

    return chars.length <= 120 ? line : chars.slice(0, 120).join('').trimEnd() + '...';
}
