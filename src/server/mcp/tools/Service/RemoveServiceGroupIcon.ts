/** App\Mcp\Tools\Service\RemoveServiceGroupIcon (remove_service_group_icon). */
import { Storage } from '@/server/storage';
import type { McpContext } from '../../McpContext';
import { ServiceGroups } from './ServiceGroups';
import { ServiceTool } from './ServiceTool';
import { ServiceWork } from './ServiceWork';

type Bag = Record<string, unknown>;

export class RemoveServiceGroupIcon extends ServiceTool {
    static override phpClass = 'App\\Mcp\\Tools\\Service\\RemoveServiceGroupIcon';
    static override notAudited = 'Cosmetic';
    protected readonly toolName = 'remove_service_group_icon';

    async handle(context: McpContext, args: Bag): Promise<Bag> {
        const data = await this.validate(args, {
            machine: ['required', ServiceWork.reference()],
            group: ['required', ServiceWork.reference()],
        } as never);
        const machine = await context.machine(data.machine);
        const group = await ServiceGroups.find(machine, data.group);
        const had = group.icon_path !== null && group.icon_path !== undefined;
        if (had) {
            await Storage.disk('public').delete(group.icon_path as string);
            await group.forceFill({ icon_path: null }).save();
        }

        return {
            group: { id: group.id, name: group.name, machine: { id: machine.id, name: machine.name } },
            removed: had,
        };
    }
}
