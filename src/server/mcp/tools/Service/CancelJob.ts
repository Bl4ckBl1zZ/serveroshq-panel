/** App\Mcp\Tools\Service\CancelJob (cancel_job): stops waiting on a job, and asks the machine to cancel it. */
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import type { McpContext } from '../../McpContext';
import { ToolError } from '../../ToolError';
import { ServiceTool } from './ServiceTool';
import { ServiceView } from './ServiceView';
import { ServiceWork } from './ServiceWork';

type Bag = Record<string, unknown>;

export class CancelJob extends ServiceTool {
    static override phpClass = 'App\\Mcp\\Tools\\Service\\CancelJob';
    protected readonly toolName = 'cancel_job';

    async handle(context: McpContext, args: Bag): Promise<Bag> {
        const data = await this.validate(args, { job: ['required', 'string', 'max:64'] } as never);
        const job = await ServiceWork.job(context, data.job);
        if (!job.isActive()) throw new ToolError('This job has already finished.');

        const wasStale = job.isStale();
        await DaemonJobQueue.make().stopWaiting(job);
        const machine = await job.related<Machine>('machine');
        await context.record('job.abandon', job.service ?? machine.name, machine, { kind: job.kind });
        const error = (job.error ?? {}) as Bag;

        return {
            job: await ServiceView.job(context, job, 10),
            wasStale,
            note: (error.message ?? null) === DaemonJob.STOPPED
                ? 'ServerOS stopped waiting on it and asked the machine to cancel it.'
                : 'ServerOS stopped waiting on it. The machine couldn’t be reached to cancel it.',
        };
    }
}
