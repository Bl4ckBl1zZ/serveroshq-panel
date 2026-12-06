/** App\Mcp\Tools\Service\ListServiceGroups (list_service_groups). */
import { blank } from '@/server/laravel/validation/support';
import { ServiceGroup } from '@/server/models/ServiceGroup';
import type { McpContext } from '../../McpContext';
import { ServiceGroups } from './ServiceGroups';
import { ServiceTool } from './ServiceTool';
import { ServiceWork } from './ServiceWork';

type Bag = Record<string, unknown>;

export class ListServiceGroups extends ServiceTool {
    static override phpClass = 'App\Mcp\Tools\Service\ListServiceGroups';
    protected readonly toolName = 'list_service_groups';

    async handle(context: McpContext, args: Bag): Promise<Bag> {
        const data = await this.validate(args, { machine: ['sometimes', ServiceWork.reference()] } as never);
        const groups = await ServiceGroups.of(context);
        if (data.machine === undefined || data.machine === null) {
            const scans = await ServiceGroups.scan(context, groups);
            const presented: Bag[] = [];
            for (const group of groups) presented.push(await ServiceGroups.present(context, group, null, groups, scans));

            return { groups: presented, url: context.url('/services') };
        }

        const machine = await context.machine(data.machine);
        const shown = ServiceGroup.onMachine(groups, machine.id);
        const scans = await ServiceGroups.scan(context, shown, machine);
        const services = scans.get(machine.id)?.services ?? [];
        const loose = services.filter((s) => ServiceGroups.containing(groups, machine, s) === null);
        const byProject = new Map<string, Bag[]>();
        for (const s of loose) {
            const project = ((s.details ?? {}) as Bag).compose_project ?? null;
            if (blank(project)) continue;
            byProject.set(String(project), [...(byProject.get(String(project)) ?? []), s]);
        }
        const stacks = [...byProject].filter(([, inside]) => inside.length > 1);
        const stacked = stacks.flatMap(([, inside]) => inside.map((s) => s.key));

        const presented: Bag[] = [];
        for (const group of shown) presented.push(await ServiceGroups.present(context, group, machine, groups, scans));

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
