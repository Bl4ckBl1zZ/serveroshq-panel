/**
 * App\Jobs\AdvanceIntegrationOperation (ShouldQueue): moves a server change
 * (ServerOperations) on one step and queues itself again for the next one.
 */
import { now } from '@/server/laravel/clock';
import { report } from '@/server/log';
import { IntegrationOperation } from '@/server/models/IntegrationOperation';
import { Job } from '@/server/queue/Job';
import { ServerOperations } from '@/server/support/Integrations/Servers/ServerOperations';

export class AdvanceIntegrationOperation extends Job {
    static override phpClass = 'App\\Jobs\\AdvanceIntegrationOperation';

    override tries: number | null = 1;
    override timeout: number | null = 120;

    constructor(public operationId: number) {
        super();
    }

    override async handle(): Promise<void> {
        const operation = await IntegrationOperation.query().find(this.operationId);
        if (operation === null || !operation.active()) return;
        const operations = ServerOperations.make();

        let wait: number | null;
        try {
            wait = await operations.advance(operation);
        } catch (e) {
            report(e);
            await operations.giveUp(operation);

            return;
        }

        if (wait !== null) {
            await AdvanceIntegrationOperation.dispatch(operation.id).delay(now().addSeconds(wait));
        }
    }
}
