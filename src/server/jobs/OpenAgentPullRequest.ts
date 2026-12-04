/**
 * App\Jobs\OpenAgentPullRequest (app/Jobs/OpenAgentPullRequest.php): opens the pull request
 * with an agent's change, after the step that ran it finished.
 */
import { Job } from '@/server/queue/Job';
import { WorkflowEngine } from '@/server/support/Workflows/WorkflowEngine';

export class OpenAgentPullRequest extends Job {
    static override phpClass = 'App\\Jobs\\OpenAgentPullRequest';

    override tries: number | null = 1;

    override timeout: number | null = 300;

    constructor(
        public runId: number,
        public node: string,
        public jobId: string,
    ) {
        super();
    }

    override async handle(engine: WorkflowEngine = WorkflowEngine.make()): Promise<void> {
        await engine.agentPullRequest(this.runId, this.node, this.jobId);
    }
}
