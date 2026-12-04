/** App\Mcp\Tools\Service\RemoveServiceIcon (remove_service_icon). */
import { ServiceLabels } from '@/server/support/Deploys/ServiceLabels';
import type { McpContext } from '../../McpContext';
import { ServiceTool } from './ServiceTool';
import { ServiceWork } from './ServiceWork';

type Bag = Record<string, unknown>;

export class RemoveServiceIcon extends ServiceTool {
    static override phpClass = 'App\\Mcp\\Tools\\Service\\RemoveServiceIcon';
    static override notAudited = 'Cosmetic';
    protected readonly toolName = 'remove_service_icon';

    async handle(context: McpContext, args: Bag): Promise<Bag> {
        const data = await this.validate(args, ServiceWork.serviceArguments() as never);
        const [machine, service] = await ServiceWork.find(context, data);
        const had = service.icon !== null && service.icon !== undefined;
        await ServiceLabels.setIcon(machine, service, null);

        return {
            service: { key: service.key, name: service.display, machine: { id: machine.id, name: machine.name } },
            removed: had,
        };
    }
}
