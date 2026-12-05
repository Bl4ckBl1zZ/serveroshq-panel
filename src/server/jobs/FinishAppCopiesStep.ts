/**
 * App\Jobs\FinishAppCopiesStep (ShouldQueue, 1 try, 2 minutes): moves an app's copies
 * elsewhere on after a daemon job finished, when the gateway couldn't have the app's lock
 * straight away: the gateway never waits on it, and the step isn't left for checkNodes()
 * to find stuck.
 */
import { DaemonJob } from '@/server/models/DaemonJob';
import { Machine } from '@/server/models/Machine';
import { Job } from '@/server/queue/Job';
import { AppNodes } from '@/server/support/Deploys/AppNodes';

export class FinishAppCopiesStep extends Job {
    static override phpClass = 'App\\Jobs\\FinishAppCopiesStep';

    override tries: number | null = 1;

    override timeout: number | null = 120;

    constructor(
        public jobId: string,
        public entryId: number,
        public app: string,
    ) {
        super();
    }

    override async handle(nodes: AppNodes = AppNodes.make()): Promise<void> {
        const job = await DaemonJob.query().find(this.jobId);
        const entry = await Machine.query().find(this.entryId);
        if (job !== null && entry !== null) {
            await nodes.jobFinishedFor(job, entry, this.app);
        }
    }
}
