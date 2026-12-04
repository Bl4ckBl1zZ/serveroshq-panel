/** App\Mcp\Tools\Service\RenameService (rename_service): the name a service goes by in ServerOS. */
import { ServiceLabels } from '@/server/support/Deploys/ServiceLabels';
import type { McpContext } from '../../McpContext';
import { ServiceTool } from './ServiceTool';
import { ServiceWork } from './ServiceWork';

type Bag = Record<string, unknown>;

export class RenameService extends ServiceTool {
    static override phpClass = 'App\\Mcp\\Tools\\Service\\RenameService';
    protected readonly toolName = 'rename_service';

    async handle(context: McpContext, args: Bag): Promise<Bag> {
        const data = await this.validate(args, { ...ServiceWork.serviceArguments(), label: ['present', 'nullable', 'string', 'max:60'] } as never);
        const [found, service] = await ServiceWork.find(context, data);
        let machine = found;
        const before = ServiceLabels.display(machine, service);
        await ServiceLabels.set(machine, service, typeof data.label === 'string' ? data.label : null);
        machine = (await machine.fresh()) ?? machine;
        const after = ServiceLabels.display(machine, service);
        if (before !== after) await context.record('service.rename', after, machine, { from: before });

        return {
            service: { key: service.key, machine: { id: machine.id, name: machine.name } },
            name: after,
            label: ServiceLabels.for(machine, service),
            previousName: before,
            changed: before !== after,
        };
    }
}
