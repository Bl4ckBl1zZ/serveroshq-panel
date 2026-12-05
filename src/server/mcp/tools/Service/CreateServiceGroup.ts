/** App\Mcp\Tools\Service\CreateServiceGroup (create_service_group). */
import { ServiceGroup } from '@/server/models/ServiceGroup';
import type { McpContext } from '../../McpContext';
import { ServiceGroups } from './ServiceGroups';
import { ServiceTool } from './ServiceTool';

type Bag = Record<string, unknown>;

const phpTrim = (s: string): string => s.replace(/^[ \t\n\r\0\x0B]+|[ \t\n\r\0\x0B]+$/g, '');

export class CreateServiceGroup extends ServiceTool {
    static override phpClass = 'App\\Mcp\\Tools\\Service\\CreateServiceGroup';
    protected readonly toolName = 'create_service_group';

    async handle(context: McpContext, args: Bag): Promise<Bag> {
        const data = await this.validate(args, ServiceGroups.rules(true) as never);
        const machine = await context.machine(data.machine);
        const parent = await ServiceGroups.parentFor(machine, null, data.parent);
        const members = await ServiceGroups.members(context, machine, Array.isArray(data.services) ? data.services : []);
        const moved = await ServiceGroups.losing(machine, null, members);
        const group = await ServiceGroup.put(machine, new ServiceGroup(), phpTrim(String(data.name)), members, parent);
        await context.record('service_group.create', group.name, machine, parent ? { services: members.length, inside: parent.name } : { services: members.length });

        return {
            group: await ServiceGroups.present(context, machine, group),
            movedFrom: moved,
        };
    }
}
