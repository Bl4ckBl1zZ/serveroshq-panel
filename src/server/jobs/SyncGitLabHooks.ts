/**
 * App\Jobs\SyncGitLabHooks (ShouldQueue, 3 tries, 60 s apart): takes the webhooks no app
 * needs any more off the workspace's GitLab projects.
 */
import { Workspace } from '@/server/models/Workspace';
import { Job } from '@/server/queue/Job';
import { GitLabHooks } from '@/server/support/Integrations/GitLab/GitLabHooks';

export class SyncGitLabHooks extends Job {
    static override phpClass = 'App\\Jobs\\SyncGitLabHooks';

    override tries: number | null = 3;
    override backoff: number | number[] | null = 60;

    constructor(public workspaceId: number) {
        super();
    }

    override async handle(): Promise<void> {
        const workspace = await Workspace.query().find(this.workspaceId);
        if (workspace !== null) await GitLabHooks.make().sync(workspace);
    }
}
