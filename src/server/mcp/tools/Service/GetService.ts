/** App\Mcp\Tools\Service\GetService (get_service): one service, as its page shows it. */
import { WorkspacePermission } from '@/server/enums/WorkspacePermission';
import { httpBuildQuery } from '@/server/httpClient/php';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { McpContext } from '../../McpContext';
import { Present } from '../../Present';
import { ServiceGroups } from './ServiceGroups';
import { ServiceTool } from './ServiceTool';
import { ServiceView } from './ServiceView';
import { ServiceWork } from './ServiceWork';

type Bag = Record<string, unknown>;

export class GetService extends ServiceTool {
    static override phpClass = 'App\\Mcp\\Tools\\Service\\GetService';
    protected readonly toolName = 'get_service';
    private readonly work = ServiceWork.make();

    async handle(context: McpContext, args: Bag): Promise<Bag> {
        const data = await this.validate(args, {
            ...ServiceWork.serviceArguments(),
            range: ['sometimes', 'string', `in:${Object.keys(ServiceView.RANGES).join(',')}`],
            jobs: ['sometimes', 'integer', 'min:0', 'max:30'],
        } as never);
        const [machine, service] = await ServiceWork.find(context, data);
        const key = String(service.key);
        const group = ServiceGroups.containing(await ServiceGroups.of(context), machine, service);
        const app = service.app ?? null;

        const jobs = await DaemonJob.query()
            .with('machine', 'user')
            .where('machine_id', machine.id)
            .where((q) => {
                q.where((inner) => inner.where('service', key).whereIn('kind', ServiceWork.SERVICE_JOBS));
                if (app !== null && app !== '' && app !== false) q.orWhere((inner) => inner.where('service', app).where('kind', 'deploy'));
            })
            .latest()
            .limit(data.jobs === undefined ? 10 : Math.trunc(Number(data.jobs)))
            .get();

        const unavailable = await this.work.unavailable(machine);
        const canManage = await context.can(WorkspacePermission.ManageMachines);
        const shown: Bag[] = [];
        for (const job of jobs) shown.push(await ServiceView.job(context, job, 5));
        const ports = Array.isArray(service.ports) ? service.ports : [];

        return {
            service: ServiceView.row(context, machine, service, group),
            machine: { id: machine.id, name: machine.name, status: Present.connection(machine) },
            details: ServiceView.details(service),
            links: ports.map((port) => machine.localAddress(Math.trunc(Number(port)) || 0)).filter((link): link is string => link !== null && link !== ''),
            usage: await ServiceView.usage(machine, key, String(data.range ?? '1h')),
            jobs: shown,
            app: await ServiceView.app(machine, service),
            controls: {
                managed: service.managed,
                canControl: canManage && Boolean(service.managed) && unavailable === null,
                canRunCommands: canManage && Boolean(service.managed) && Boolean(service.container) && unavailable === null,
                unavailable,
                note: !canManage
                    ? 'Your role can look but not act on services.'
                    : !service.managed
                        ? 'ServerOS found this service but doesn’t control it yet: adopt_service adopts it (it changes nothing about the service itself).'
                        : null,
            },
            logsUrl: context.url('/logs?' + httpBuildQuery({ machine: machine.id, service: service.name ?? key })),
        };
    }
}
