/** App\Mcp\Tools\Service\GetJob (get_job). */
import type { McpContext } from '../../McpContext';
import { ServiceTool } from './ServiceTool';
import { ServiceView } from './ServiceView';
import { ServiceWork } from './ServiceWork';

type Bag = Record<string, unknown>;

export class GetJob extends ServiceTool {
    static override phpClass = 'App\\Mcp\\Tools\\Service\\GetJob';
    protected readonly toolName = 'get_job';

    async handle(context: McpContext, args: Bag): Promise<Bag> {
        const data = await this.validate(args, {
            job: ['required', 'string', 'max:64'],
            log_lines: ['sometimes', 'integer', 'min:0', 'max:500'],
            wait: ServiceWork.waitRules(),
        } as never);
        const job = await context.waitForJob(await ServiceWork.job(context, data.job), Math.trunc(Number(data.wait ?? 0)));

        return ServiceView.job(context, job, data.log_lines === undefined || data.log_lines === null ? 40 : Math.trunc(Number(data.log_lines)));
    }
}
