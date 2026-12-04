/** App\Mcp\Tools\Deploy\UpdateSiteSettings (update_site_settings). */
import { ValidationException } from '@/server/laravel/validation';
import { AppVersionController } from '@/server/http/controllers/AppVersionController';
import { isRuntimeException } from '@/server/support/Deploys/php';
import { SiteSwitches } from '@/server/support/Deploys/SiteSwitches';
import type { McpContext } from '../../McpContext';
import { Present } from '../../Present';
import { Scopes } from '../../Scopes';
import { ToolError } from '../../ToolError';
import { DeployTool } from './DeployTool';
import { Deploys } from './Deploys';

export class UpdateSiteSettings extends DeployTool {
    static override phpClass = 'App\\Mcp\\Tools\\Deploy\\UpdateSiteSettings';
    protected readonly toolName = 'update_site_settings';

    override scope(): string {
        return Scopes.WRITE;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(args, { machine: ['required', Deploys.reference()], app: ['required', Deploys.reference()], wait: Deploys.waitRules() } as never);
        const machine = await context.machine(data.machine);
        const app = await Deploys.appName(context, machine, data.app);
        const last = await AppVersionController.lastDeployOf(machine, app);
        if (last === null) throw new ToolError(`${app} wasn’t deployed from code, so it has no site switches.`);

        const fields = SiteSwitches.fields();
        const input = Object.fromEntries(Object.entries(args).filter(([key]) => fields.includes(key)));
        if (Object.keys(input).length === 0) throw new ToolError('Say what to change: maintenance, maintenance_page, password_protect, password, www_redirect or redirects.');

        let job;
        try {
            job = await SiteSwitches.make().update(machine, app, context.user, input);
        } catch (e) {
            if (e instanceof ValidationException) throw new ToolError(Object.values(e.errors).map((m) => String(m[0])).join(' '));
            if (isRuntimeException(e)) throw new ToolError(e.message);
            throw e;
        }
        job = await context.waitForJob(job, Math.trunc(Number(data.wait ?? 0)));
        await machine.refresh();
        const spec = ((last.command ?? {}) as Record<string, unknown>).job as Record<string, unknown> | undefined;
        const domains = spec?.domains;
        const { job: _job, supported: _supported, ...site } = await SiteSwitches.props(machine, app, Array.isArray(domains) ? domains : domains && typeof domains === 'object' ? Object.values(domains) : domains === undefined || domains === null ? [] : [domains]);

        return {
            jobId: job.id,
            state: job.state,
            machine: { id: machine.id, name: machine.name },
            app,
            site,
            job: await Present.job(job, 20),
            next: 'The site changes in a few seconds, without a redeploy. Follow it with get_job (id ' + job.id + ').',
        };
    }
}
