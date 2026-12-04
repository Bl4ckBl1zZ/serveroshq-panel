/**
 * App\Mcp\Tools\Service\ServiceAction (app/Mcp/Tools/Service/ServiceAction.php): start, stop,
 * restart and reload: one service_action job each, and the app's copies on other machines follow.
 */
import { AppNodes } from '@/server/support/Deploys/AppNodes';
import type { McpContext } from '../../McpContext';
import { ServiceTool } from './ServiceTool';
import { ServiceView } from './ServiceView';
import { ServiceWork } from './ServiceWork';

type Bag = Record<string, unknown>;

export abstract class ServiceAction extends ServiceTool {
    protected readonly work = ServiceWork.make();

    protected abstract action(): string;

    protected abstract doing(): string;

    protected check(_data: Bag, _service: Bag): void {}

    protected rules(): Record<string, unknown> {
        return { ...ServiceWork.serviceArguments(), wait: ServiceWork.waitRules() };
    }

    async handle(context: McpContext, args: Bag): Promise<Bag> {
        const data = await this.validate(args, this.rules() as never);
        const [machine, service] = await ServiceWork.find(context, data);
        ServiceWork.requireManaged(service);
        this.check(data, service);

        const key = String(service.key);
        let job = await this.work.queue(context, machine, 'service_action', { type: 'service_action', service: key, action: this.action() }, key);
        // An app stopped here stops its copies on other machines too.
        await AppNodes.make().serviceAction(machine, service, this.action(), context.user);
        job = await context.waitForJob(job, Math.trunc(Number(data.wait ?? 0)));

        return {
            service: { key, name: service.display, machine: { id: machine.id, name: machine.name }, statusBefore: service.status ?? 'unknown' },
            job: await ServiceView.job(context, job, 20),
            note: job.state === 'succeeded'
                ? 'Done. The machine rescans after this, so list_services and get_service show the new status within a few seconds.'
                : job.state === 'queued' || job.state === 'running'
                    ? `${this.doing()} ${String(service.display)} on ${machine.name}. Follow it with get_job.`
                    : 'It didn’t work: see job.error.',
        };
    }
}
