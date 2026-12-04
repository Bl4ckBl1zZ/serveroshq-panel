/**
 * App\Mcp\Tools\Service\ServiceVisibility (app/Mcp/Tools/Service/ServiceVisibility.php): hiding
 * services from the panel's lists, and showing them again, for hide_service and unhide_service.
 */
import { ServiceLabels } from '@/server/support/Deploys/ServiceLabels';
import type { McpContext } from '../../McpContext';
import { ServiceWork } from './ServiceWork';

type Bag = Record<string, unknown>;

export class ServiceVisibility {
    static readonly phpClass = 'App\\Mcp\\Tools\\Service\\ServiceVisibility';

    static rules(): Record<string, unknown[]> {
        return {
            machine: ['required', ServiceWork.reference()],
            service: ['required_without:services', ServiceWork.reference()],
            services: ['required_without:service', 'array', 'max:100'],
            'services.*': [ServiceWork.reference()],
        };
    }

    static async apply(context: McpContext, data: Bag, hidden: boolean): Promise<Bag> {
        const machine = await context.machine(data.machine);
        const given = data.services !== undefined && data.services !== null ? (Array.isArray(data.services) ? data.services : Object.values(data.services as Bag)) : [data.service];
        const references = [...new Set(given)];
        const services: Bag[] = [];
        for (const reference of references) services.push(await context.service(machine, String(reference)));
        const changed = services.filter((service) => ServiceLabels.isHidden(machine, service) !== hidden);

        if (changed.length > 0) {
            await ServiceLabels.setHidden(machine, changed, hidden);
            const subject = changed.length === 1 ? ServiceLabels.display(machine, changed[0]) : `${changed.length} services`;
            await context.record(hidden ? 'service.hide' : 'service.unhide', subject, machine);
        }

        return {
            machine: { id: machine.id, name: machine.name },
            services: services.map((service) => ({ key: service.key, name: ServiceLabels.display(machine, service), hidden })),
            changed: changed.length,
            hiddenOnMachine: (machine.hidden_services ?? []).length,
        };
    }
}
