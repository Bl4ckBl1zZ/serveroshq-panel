/**
 * App\Http\Controllers\GitHubRepositoryController (app/Http/Controllers/GitHubRepositoryController.php):
 * the connected GitHub accounts' repositories and a repository's branches, to pick one to deploy.
 */
import { Gate } from '@/server/auth/gate';
import type { GitHubInstallation } from '@/server/models/GitHubInstallation';
import { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { GitHubApp } from '@/server/support/GitHub/GitHubApp';
import { abortIf, json } from '../responses';
import type { Handler } from '../types';

/** The connected GitHub accounts' repositories, to pick one to deploy. */
export const index: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    await Gate.forUser(req.user<User>()).authorize('manageMachines', workspace);

    const enabled = await GitHubApp.enabled();
    const installations = enabled ? ((await workspace.githubInstallations().get()) as GitHubInstallation[]) : [];
    const ids = installations.map((installation) => installation.connected_by).filter((id) => id !== null && id !== undefined && id !== 0);
    const people = new Map<number, string>();
    if (ids.length > 0) {
        for (const person of (await User.query().whereIn('id', ids).get()) as User[]) people.set(person.id, person.name);
    }

    return json({
        enabled,
        connected: installations.length > 0,
        accounts: installations.map((installation) => ({
            login: installation.account_login,
            type: installation.account_type,
            connectedBy: installation.connected_by === null ? null : (people.get(installation.connected_by) ?? null),
        })),
        repositories: installations.length > 0 ? await GitHubApp.make().repositoriesFor(workspace) : [],
    });
};

export const branches: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    await Gate.forUser(req.user<User>()).authorize('manageMachines', workspace);
    const owner = String(req.routeParameter('owner'));
    const repo = String(req.routeParameter('repo'));
    abortIf(owner === '.' || owner === '..' || repo === '.' || repo === '..', 404);

    return json({ branches: (await GitHubApp.make().branchesFor(workspace, owner, repo)) ?? [] });
};
