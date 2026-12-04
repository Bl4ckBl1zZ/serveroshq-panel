/**
 * App\Http\Controllers\GitLabRepositoryController: the connected GitLab accounts' projects
 * and a project's branches, for the deploy dialog.
 *
 *   index     GET {workspace}/gitlab/repositories  workspace.gitlab.repositories
 *   branches  GET {workspace}/gitlab/branches      workspace.gitlab.branches
 */
import { Gate } from '@/server/auth/gate';
import type { Workspace } from '@/server/models/Workspace';
import { GitLabRepositories } from '@/server/support/Integrations/GitLab/GitLabRepositories';
import { IntegrationFailed } from '@/server/support/Integrations/IntegrationFailed';
import { app } from '@/server/laravel/container';
import { abort, json } from '../responses';
import type { Handler } from '../types';

const gitlab = (): GitLabRepositories => (app.bound(GitLabRepositories.phpClass) ? app.make<GitLabRepositories>(GitLabRepositories.phpClass) : new GitLabRepositories());

/** The connected GitLab accounts' projects, to pick one to deploy. */
export const index: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    await Gate.authorize('manageMachines', workspace);
    const list = await gitlab().listFor(workspace);

    return json({ connected: list.accounts.length > 0, ...list });
};

export const branches: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    await Gate.authorize('manageMachines', workspace);
    const repo = String((await req.validate({ repo: ['required', 'string', 'max:500'] })).repo);
    const repositories = gitlab();
    const found = await repositories.find(workspace, repo);
    if (found === null) abort(404);

    try {
        return json({ branches: await repositories.branches(found![0], found![1]) });
    } catch (e) {
        if (!(e instanceof IntegrationFailed)) throw e;
        return json({ branches: [] });
    }
};
