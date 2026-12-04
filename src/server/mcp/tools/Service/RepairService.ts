/** App\Mcp\Tools\Service\RepairService (repair_service). */
import type { McpContext } from '../../McpContext';
import { ServiceTool } from './ServiceTool';
import { ServiceView } from './ServiceView';
import { ServiceWork } from './ServiceWork';

type Bag = Record<string, unknown>;

export class RepairService extends ServiceTool {
    static override phpClass = 'App\\Mcp\\Tools\\Service\\RepairService';
    protected readonly toolName = 'repair_service';
    private readonly work = ServiceWork.make();

    async handle(context: McpContext, args: Bag): Promise<Bag> {
        const data = await this.validate(args, { ...ServiceWork.serviceArguments(), wait: ServiceWork.waitRules() } as never);
        const [machine, service] = await ServiceWork.find(context, data);
        ServiceWork.requireManaged(service);
        ServiceWork.requireContainer(service);

        const key = String(service.key);
        const job = await this.work.queue(context, machine, 'service_repair', { type: 'service_repair', service: key }, key);

        return {
            service: { key, name: service.display, machine: { id: machine.id, name: machine.name } },
            job: await ServiceView.job(context, await context.waitForJob(job, Math.trunc(Number(data.wait ?? 0))), 20),
            note: `Repairing ${String(service.display)} on ${machine.name}. Once the job succeeds, its result has the new key.`,
        };
    }
}
