/**
 * App\Http\Controllers\ServiceDetectController (app/Http/Controllers/ServiceDetectController.php):
 * looks at a repository and says what it is and how to deploy it.
 *
 *   __invoke  POST {workspace}/services/detect   #[NotAudited]
 */
import { Gate } from '@/server/auth/gate';
import type { Workspace } from '@/server/models/Workspace';
import { NotAudited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { GitRemote } from '@/server/support/Deploys/GitRemote';
import { GitLabDetector } from '@/server/support/Integrations/GitLab/GitLabDetector';
import { GitHubRateLimited } from '@/server/support/ServiceTemplates/GitHubRateLimited';
import { RepositoryDetector } from '@/server/support/ServiceTemplates/RepositoryDetector';
import { json } from '../responses';
import type { Handler } from '../types';

export const audit: ControllerAudit = { __invoke: NotAudited('Looks at a repository; nothing changes') };

export const __invoke: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    await Gate.authorize('manageMachines', workspace);

    const data = await req.validate({
        repository: ['required', 'string', 'max:300'],
        machine: ['sometimes', 'nullable', 'integer'],
    });
    const machine = data.machine !== undefined && data.machine !== null ? await workspace.machines().find(data.machine) : null;
    const repository = String(data.repository);

    // Other hosts are read by the machine (deploy/inspect), not GitHub's API. GitLab projects are read through GitLab's API instead.
    if (!RepositoryDetector.onGitHub(repository) && !(await GitLabDetector.make().handles(repository, workspace))) {
        const trimmed = repository.trim();
        const looksLikeRepo = trimmed.toLowerCase().startsWith('https://') || GitRemote.isSsh(trimmed);

        return json({
            message: looksLikeRepo ? 'This repository isn’t on GitHub, so the machine reads it.' : 'Paste a repository link, like https://github.com/you/app.',
            errors: { repository: [looksLikeRepo ? 'This repository isn’t on GitHub, so the machine you deploy to reads it. Choose the machine, then look again.' : 'Paste a repository link, like https://github.com/you/app or https://gitlab.com/you/app.'] },
            inspect: looksLikeRepo,
        }, 422);
    }

    try {
        return json(await RepositoryDetector.make().detect(repository, workspace, machine !== null ? DaemonJobQueue.canDeployBuild(machine) : true));
    } catch (e) {
        // GitHub's API is out of requests for now: the machine can read a public repository itself, with no limit.
        if (!(e instanceof GitHubRateLimited)) throw e;
        if (machine === null || !DaemonJobQueue.canDeployBuild(machine)) throw e;

        return json({
            message: 'GitHub is busy, so the machine reads the repository.',
            errors: { repository: ['GitHub is busy, so the machine you deploy to reads the repository instead.'] },
            inspect: true,
        }, 422);
    }
};
