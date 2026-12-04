/** App\Mcp\Tools\Service\AdoptService (adopt_service). */
import type { McpContext } from '../../McpContext';
import { ToolError } from '../../ToolError';
import { ServiceTool } from './ServiceTool';
import { ServiceView } from './ServiceView';
import { ServiceWork } from './ServiceWork';

type Bag = Record<string, unknown>;

export class AdoptService extends ServiceTool {
    static override phpClass = 'App\\Mcp\\Tools\\Service\\AdoptService';
    protected readonly toolName = 'adopt_service';
    private readonly work = ServiceWork.make();

    async handle(context: McpContext, args: Bag): Promise<Bag> {
        const data = await this.validate(args, { ...ServiceWork.serviceArguments(), wait: ServiceWork.waitRules() } as never);
        const [machine, service] = await ServiceWork.find(context, data);
        if (service.managed) throw new ToolError(`${String(service.display)} is already adopted: ServerOS controls it. Nothing to do.`);

        const key = String(service.key);
        const job = await this.work.queue(context, machine, 'adopt', { type: 'adopt', service: key, dry_run: false }, key);

        return {
            service: { key, name: service.display, machine: { id: machine.id, name: machine.name } },
            job: await ServiceView.job(context, await context.waitForJob(job, Math.trunc(Number(data.wait ?? 0))), 20),
            note: 'Once the job has finished and the machine has rescanned, get_service shows it as managed.',
        };
    }
}
