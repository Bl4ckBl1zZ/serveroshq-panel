/** App\Mcp\Tools\Service\RetryJob (retry_job): sends a deploy again. */
import type { Machine } from '@/server/models/Machine';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { AppDeploys } from '@/server/support/Deploys/AppDeploys';
import type { McpContext } from '../../McpContext';
import { ToolError } from '../../ToolError';
import { ServiceTool } from './ServiceTool';
import { ServiceView } from './ServiceView';
import { ServiceWork } from './ServiceWork';

type Bag = Record<string, unknown>;

export class RetryJob extends ServiceTool {
    static override phpClass = 'App\\Mcp\\Tools\\Service\\RetryJob';
    protected readonly toolName = 'retry_job';
    private readonly work = ServiceWork.make();

    async handle(context: McpContext, args: Bag): Promise<Bag> {
        const data = await this.validate(args, { job: ['required', 'string', 'max:64'], wait: ServiceWork.waitRules() } as never);
        const job = await ServiceWork.job(context, data.job);
        if (job.kind !== 'deploy') throw new ToolError(`Only deploys can be retried. This is a ${job.kind} job: do the action again instead.`);
        if (!job.isRetryable()) throw new ToolError('This deploy was sent before ServerOS kept deploy settings, so it can’t be retried. Deploy it again from the library.');
        if (job.isActive() && !job.isStale()) throw new ToolError('This deploy is still running.');
        const machine = await job.related<Machine>('machine');
        if (typeof job.service === 'string') {
            const busy = await AppDeploys.busy(machine, job.service, job.id);
            if (busy !== null) throw new ToolError(`${job.service} is deploying now (job ${busy.id}). Wait for it to finish first.`);
        }
        const reason = await this.work.unavailable(machine, job.kind);
        if (reason !== null) throw new ToolError(reason);

        const replaced = job.isActive();
        if (replaced) await DaemonJobQueue.make().stopWaiting(job);
        const retry = await this.work.retry(context, job);

        return {
            job: await ServiceView.job(context, await context.waitForJob(retry, Math.trunc(Number(data.wait ?? 0))), 20),
            retriedFrom: { id: job.id, state: job.state, cancelledFirst: replaced },
        };
    }
}
