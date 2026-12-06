/** App\Mcp\Tools\Service\DeleteServiceGroup (delete_service_group). */
import { ServiceGroup } from '@/server/models/ServiceGroup';
import { Storage } from '@/server/storage';
import type { McpContext } from '../../McpContext';
import { ServiceGroups } from './ServiceGroups';
import { ServiceTool } from './ServiceTool';
import { ServiceWork } from './ServiceWork';

type Bag = Record<string, unknown>;

export class DeleteServiceGroup extends ServiceTool {
    static override phpClass = 'App\\Mcp\\Tools\\Service\\DeleteServiceGroup';
    protected readonly toolName = 'delete_service_group';

    async handle(context: McpContext, args: Bag): Promise<Bag> {
        const data = await this.validate(args, {
            group: ['required', ServiceWork.reference()],
            confirm: ['nullable', 'string', 'max:200'],
        } as never);
        const group = await ServiceGroups.find(context, data.group);
        ServiceWork.confirm(data, [group.name], 'group');
        if (group.icon_path !== null && group.icon_path !== undefined) await Storage.disk('public').delete(group.icon_path);
        await ServiceGroup.remove(group);
        await context.record('service_group.delete', group.name);

        return {
            deleted: { id: group.id, name: group.name },
            servicesUngrouped: group.memberServices().length,
        };
    }
}
