/** App\Mcp\Tools\Service\RemoveService (remove_service). */
import { LockTimeoutException } from '@/server/laravel/cache';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { AppDeploys } from '@/server/support/Deploys/AppDeploys';
import { AppNodes } from '@/server/support/Deploys/AppNodes';
import type { McpContext } from '../../McpContext';
import { ToolError } from '../../ToolError';
import { ServiceTool } from './ServiceTool';
import { ServiceView } from './ServiceView';
import { ServiceWork } from './ServiceWork';

type Bag = Record<string, unknown>;

const bool = (v: unknown): boolean => v === true || v === 1 || v === '1' || v === 'true';

export class RemoveService extends ServiceTool {
    static override phpClass = 'App\\Mcp\\Tools\\Service\\RemoveService';
    protected readonly toolName = 'remove_service';
    private readonly work = ServiceWork.make();

    async handle(context: McpContext, args: Bag): Promise<Bag> {
        const data = await this.validate(args, {
            ...ServiceWork.serviceArguments(),
            confirm: ['nullable', 'string', 'max:200'],
            delete_data: ['sometimes', 'boolean'],
            delete_adopted_volumes: ['sometimes', 'boolean'],
            wait: ServiceWork.waitRules(),
        } as never);
        const target = await context.machine(data.machine);
        const app = String(data.service ?? '').trim().replace(/^app:/, '');
        if (app !== '' && (await AppDeploys.neverRan(target, app))) {
            ServiceWork.confirm(data, [app], 'app');
            let forgotten: boolean;
            try {
                forgotten = await AppDeploys.forget(target, app);
            } catch (e) {
                if (e instanceof LockTimeoutException) throw new ToolError(`A push deploy of ${app} is being started. Try again in a moment.`);
                throw e;
            }
            if (!forgotten) {
                throw new ToolError(`${app} is deploying now. Cancel the deploy with cancel_job, or wait for it to finish, then remove it.`);
            }
            await context.record('service.remove', app, target, { never_ran: true });

            return {
                service: { key: `app:${app}`, name: app, machine: { id: target.id, name: target.name } },
                removed: true,
                note: `${app} never ran on ${target.name}, so it was removed from ServerOS: its settings and page are gone. Deploying the same name again starts fresh.`,
            };
        }
        const [machine, service] = await ServiceWork.find(context, data);
        ServiceWork.confirm(data, [String(service.name ?? service.key)], 'service');

        const key = String(service.key);
        const container = key.startsWith('docker:');
        if (!container && !(key.startsWith('systemd:') && DaemonJobQueue.canRemoveSystemd(machine))) {
            throw new ToolError(key.startsWith('systemd:')
                ? `${machine.name}’s daemon is too old to remove a systemd service. It updates itself, or run “sudo serverosd update” on the machine.`
                : 'ServerOS can only remove containers and systemd services.');
        }
        if (!container && bool(data.delete_data ?? false)) {
            throw new ToolError('A systemd service has no volumes: removing it never touches its files or data. Leave delete_data out.');
        }
        const adopted = (service.origin ?? null) !== 'created';
        const deleteData = bool(data.delete_data ?? false);
        const deleteAdoptedVolumes = bool(data.delete_adopted_volumes ?? false);
        if (adopted && deleteData && !deleteAdoptedVolumes) {
            throw new ToolError(`${String(service.display)} was adopted, so deleting its data needs delete_adopted_volumes set to true as well. Check with the person first; folders on the machine are never touched either way.`);
        }

        const remove = { type: 'service_remove', service: key, delete_data: deleteData, delete_adopted_volumes: adopted && deleteData };
        const job = (service.managed ?? false) === true
            ? await this.work.queue(context, machine, 'service_remove', remove, key)
            : await this.work.queue(context, machine, 'adopt', { type: 'adopt', service: key, dry_run: false }, key, { kind: 'service_remove', job: remove, service: key });
        // An app removed here stops its copies on other machines too.
        await AppNodes.make().serviceAction(machine, service, 'remove', context.user);
        const details = (service.details ?? {}) as Bag;

        return {
            service: { key, name: service.display, machine: { id: machine.id, name: machine.name } },
            adopted,
            deleteData,
            composeProject: adopted ? null : (details.compose_project ?? null),
            job: await ServiceView.job(context, await context.waitForJob(job, Math.trunc(Number(data.wait ?? 0))), 20),
            note: `Removing ${String(service.display)} from ${machine.name}` + (deleteData ? `, and deleting its ${adopted ? 'Docker volumes' : 'data'}` : ', keeping its data') + '. Once the job succeeds it is gone from list_services.',
        };
    }
}
