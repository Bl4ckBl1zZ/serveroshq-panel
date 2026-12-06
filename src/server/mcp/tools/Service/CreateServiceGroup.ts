/** App\Mcp\Tools\Service\CreateServiceGroup (create_service_group). */
import { ServiceGroup } from '@/server/models/ServiceGroup';
import type { McpContext } from '../../McpContext';
import { ServiceGroups } from './ServiceGroups';
import { ServiceTool } from './ServiceTool';

type Bag = Record<string, unknown>;

const phpTrim = (s: string): string => s.replace(/^[ \t\n\r\0\x0B]+|[ \t\n\r\0\x0B]+$/g, '');
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

export class CreateServiceGroup extends ServiceTool {
    static override phpClass = 'App\\Mcp\\Tools\\Service\\CreateServiceGroup';
    protected readonly toolName = 'create_service_group';

    async handle(context: McpContext, args: Bag): Promise<Bag> {
        const data = await this.validate(args, ServiceGroups.rules(true) as never);
        const machine = await ServiceGroups.machineFor(context, data, list(data.services).length > 0);
        const parent = await ServiceGroups.parentFor(context, null, data.parent);
        const members = [
            ...(machine === null ? [] : await ServiceGroups.members(context, machine, list(data.services))),
            ...(await ServiceGroups.externals(context, list(data.external_services))),
        ];
        const moved = await ServiceGroups.losing(context, null, members);
        const group = await ServiceGroup.put(context.workspace, new ServiceGroup(), phpTrim(String(data.name)), members, parent);
        await context.record('service_group.create', group.name, machine, parent ? { services: members.length, inside: parent.name } : { services: members.length });

        return {
            group: await ServiceGroups.present(context, group),
            movedFrom: moved,
        };
    }
}
