/** App\Mcp\Tools\Deploy\RedeployApp (redeploy_app). */
import { DaemonJob } from '@/server/models/DaemonJob';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { AppDeploys } from '@/server/support/Deploys/AppDeploys';
import { BuildSettings } from '@/server/support/Deploys/BuildSettings';
import { filled } from '@/server/support/Deploys/php';
import type { McpContext } from '../../McpContext';
import { Present } from '../../Present';
import { Scopes } from '../../Scopes';
import { ToolError } from '../../ToolError';
import { DeployTool } from './DeployTool';
import { Deploys } from './Deploys';

type Bag = Record<string, unknown>;

const bool = (v: unknown): boolean => !(v === false || v === 0 || v === '0' || v === 'false' || v === null || v === undefined || v === '');
const specOf = (job: DaemonJob): Bag => {
    const spec = ((job.command ?? {}) as Bag).job;
    return spec !== null && typeof spec === 'object' && !Array.isArray(spec) ? (spec as Bag) : {};
};
const listOf = (v: unknown): unknown[] => (Array.isArray(v) ? v : v !== null && typeof v === 'object' ? Object.values(v) : []);

export class RedeployApp extends DeployTool {
    static override phpClass = 'App\\Mcp\\Tools\\Deploy\\RedeployApp';
    protected readonly toolName = 'redeploy_app';
    private readonly deploys = Deploys.make();

    override scope(): string {
        return Scopes.WRITE;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(args, {
            machine: ['required', Deploys.reference()],
            app: ['required', Deploys.reference()],
            job: ['sometimes', 'nullable', 'string', 'max:64'],
            no_cache: ['sometimes', 'boolean'],
            wait: Deploys.waitRules(),
        } as never);

        const machine = await context.machine(data.machine);
        const app = await Deploys.appName(context, machine, data.app);

        let job: DaemonJob | null;
        if (filled(data.job ?? null)) {
            job = await DaemonJob.query().where('id', String(data.job).trim()).where('machine_id', machine.id).where('kind', 'deploy').where('service', app).first();
            if (job === null) throw new ToolError(`No deploy ${String(data.job)} of ${app} on ${machine.name}. list_deploys with app=${app} shows them.`);
        } else {
            job = await Deploys.lastDeploy(machine, app);
            if (job === null) throw new ToolError(`${app} has no successful deploy on ${machine.name} to send again. list_deploys shows its deploys; retry a failed one by passing its id as job.`);
        }

        if (!job.isRetryable()) throw new ToolError('This deploy was sent before ServerOS kept deploy settings, so it can’t be retried. Deploy it again from the library.');
        if (job.isActive() && !job.isStale()) throw new ToolError('This deploy is still running.');
        await this.deploys.requireAvailable(machine);

        const spec = specOf(job);
        const repo = String(spec.repo ?? '');
        if (Deploys.fromUpload(repo) && !((await Deploys.upload(repo))?.usable() ?? false)) {
            throw new ToolError('The code uploaded for that version has been cleared, so it can’t be deployed again. Upload it again on the app’s page in the dashboard.');
        }

        const noCache = bool(data.no_cache ?? false);
        if (noCache) {
            const method = BuildSettings.fromSpec(spec).method;
            if (!DaemonJobQueue.canDeployBuild(machine) || ![BuildSettings.RAILPACK, BuildSettings.DOCKERFILE, BuildSettings.TEMPLATE].includes(method as never)) {
                throw new ToolError(
                    DaemonJobQueue.canDeployBuild(machine)
                        ? 'Only an app ServerOS builds can be built from scratch.'
                        : `${machine.name}’s daemon is too old to build from scratch. It updates itself, or run “sudo serverosd update” on the server.`,
                );
            }
        }
        const busy = await AppDeploys.busy(machine, app, job.id);
        if (busy !== null) throw new ToolError(`${app} is deploying now (job ${busy.id}). Wait for it to finish first.`);

        if (job.isActive()) await DaemonJobQueue.make().stopWaiting(job);

        let retry = noCache ? await this.deploys.deploy(context, machine, { ...spec }, true) : await this.deploys.retry(context, job);
        retry = await context.waitForJob(retry, Math.trunc(Number(data.wait ?? 0)));

        return {
            jobId: retry.id,
            state: retry.state,
            machine: { id: machine.id, name: machine.name },
            app,
            sentAgain: job.id,
            commit: filled(spec.repo ?? null) ? (spec.commit ?? null) : null,
            domains: listOf(spec.domains),
            job: await Present.job(retry, 20),
            deploymentsUrl: context.url(`/machines/${machine.id}?job=${retry.id}`),
            next: 'Follow it with get_job (id ' + retry.id + ') or list_deploys.',
        };
    }
}
