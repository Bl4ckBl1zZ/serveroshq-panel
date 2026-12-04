/** App\Mcp\Tools\Service\CloneService (clone_service). */
import { Validator } from '@/server/laravel/validation';
import { blank } from '@/server/laravel/validation/support';
import { ServiceClones } from '@/server/support/Machines/ServiceClones';
import type { McpContext } from '../../McpContext';
import { Scopes } from '../../Scopes';
import { ToolError } from '../../ToolError';
import { ServiceTool } from './ServiceTool';
import { ServiceView } from './ServiceView';
import { ServiceWork } from './ServiceWork';

type Bag = Record<string, unknown>;

export class CloneService extends ServiceTool {
    static override phpClass = 'App\\Mcp\\Tools\\Service\\CloneService';
    protected readonly toolName = 'clone_service';
    private readonly work = ServiceWork.make();

    async handle(context: McpContext, args: Bag): Promise<Bag> {
        const data = await this.validate(args, { ...ServiceWork.serviceArguments(), wait: ServiceWork.waitRules() } as never);
        const [machine, service] = await ServiceWork.find(context, data);
        const reason = await ServiceClones.unavailable(machine, service);
        if (reason !== null) throw new ToolError(reason);
        if (ServiceClones.controlsHost(service) && !context.allows(Scopes.COMMANDS)) {
            throw new ToolError(context.via === 'assistant'
                ? `${String(service.display)} can reach Docker on the machine, which is root access, and Ask AI never copies that. Tell the person to clone it from the dashboard.`
                : `${String(service.display)} can reach Docker on the machine, which is root access, so copying it needs a connection allowed to run commands. Reconnect and allow “Run commands” (it needs two-factor authentication), or clone it from the dashboard.`);
        }
        if ((args.port === undefined || args.port === null) && blank(args.domain ?? null)) {
            throw new ToolError('Say where to reach the copy: a port, or a domain.');
        }
        const validator = Validator.make(ServiceClones.normalise(args), ServiceClones.rules(machine) as never);
        if (await validator.fails()) {
            throw new ToolError('Invalid arguments: ' + validator.errors().all().join(' '));
        }

        const key = String(service.key);
        const job = await this.work.queue(context, machine, 'service_clone', ServiceClones.job(machine, key, await validator.validated()), key, null, 3600);

        return {
            service: { key, name: service.display, machine: { id: machine.id, name: machine.name } },
            job: await ServiceView.job(context, await context.waitForJob(job, Math.trunc(Number(data.wait ?? 0))), 20),
            note: `Cloning ${String(service.display)} on ${machine.name} as ${String(args.name)}. Once the job succeeds, its result has the copy’s key; it shows in list_services after the next scan.`,
        };
    }
}
