/** App\Mcp\Tools\Service\ListServiceGroups (list_service_groups). */
import { blank } from '@/server/laravel/validation/support';
import type { McpContext } from '../../McpContext';
import { ServiceGroups } from './ServiceGroups';
import { ServiceTool } from './ServiceTool';
import { ServiceWork } from './ServiceWork';

type Bag = Record<string, unknown>;

export class ListServiceGroups extends ServiceTool {
    static override phpClass = 'App\\Mcp\\Tools\\Service\\ListServiceGroups';
    protected readonly toolName = 'list_service_groups';

    async handle(context: McpContext, args: Bag): Promise<Bag> {
        const data = await this.validate(args, { machine: ['required', ServiceWork.reference()] } as never);
        const machine = await context.machine(data.machine);
        const groups = await ServiceGroups.of(machine);
        const services: Bag[] = [];
        for (const s of await context.services(machine)) services.push(await context.describeService(machine, s));
        const loose = services.filter((s) => ServiceGroups.containing(groups, s) === null);
        const byProject = new Map<string, Bag[]>();
        for (const s of loose) {
            const project = ((s.details ?? {}) as Bag).compose_project ?? null;
            if (blank(project)) continue;
            byProject.set(String(project), [...(byProject.get(String(project)) ?? []), s]);
        }
        const stacks = [...byProject].filter(([, inside]) => inside.length > 1);
        const stacked = stacks.flatMap(([, inside]) => inside.map((s) => s.key));

        const presented: Bag[] = [];
        for (const group of groups) presented.push(await ServiceGroups.present(context, machine, group));

        return {
            machine: { id: machine.id, name: machine.name },
            groups: presented,
            stacks: stacks.map(([project, inside]) => ({
                name: project.replace(/^serveros-/, ''),
                composeProject: project,
                services: inside.map((s) => ({ key: s.key, name: s.display, status: s.status ?? 'unknown' })),
            })),
            ungrouped: loose.filter((s) => !stacked.includes(s.key)).length,
            url: context.url(`/machines/${machine.id}`),
        };
    }
}
