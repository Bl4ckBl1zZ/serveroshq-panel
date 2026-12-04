/**
 * App\Jobs\RunN8nWorkflow (ShouldQueue, 1 try): calls an n8n webhook and waits for its
 * answer, outside the workflow run's lock. It runs once: the run's own timeout fails the
 * step if it's lost.
 */
import { Job } from '@/server/queue/Job';
import { N8nStep } from '@/server/support/Integrations/N8n/N8nStep';

export class RunN8nWorkflow extends Job {
    static override phpClass = 'App\\Jobs\\RunN8nWorkflow';

    override tries: number | null = 1;
    override timeout: number | null = N8nStep.ANSWER_SECONDS + 15;

    constructor(
        public runId: number,
        public node: string,
        public url: string,
        public method: string,
        public name: string,
    ) {
        super();
    }

    override async handle(): Promise<void> {
        await N8nStep.make().answer(this.runId, this.node, this.url, this.method, this.name);
    }
}
