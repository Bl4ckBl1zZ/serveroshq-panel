/** App\Mcp\Tools\Deploy\ChangeSiteLogging (change_site_logging). */
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { filled } from '@/server/support/Deploys/php';
import { ExistingSites } from '@/server/support/Traffic/ExistingSites';
import type { McpContext } from '../../McpContext';
import { Present } from '../../Present';
import { Scopes } from '../../Scopes';
import { ToolError } from '../../ToolError';
import { ServerWork } from '../Machine/ServerWork';
import { DeployTool } from './DeployTool';
import { Deploys } from './Deploys';

export class ChangeSiteLogging extends DeployTool {
    static override phpClass = 'App\\Mcp\\Tools\\Deploy\\ChangeSiteLogging';
    protected readonly toolName = 'change_site_logging';
    private readonly work = new ServerWork();

    override scope(): string {
        return Scopes.WRITE;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(args, {
            machine: ['required', Deploys.reference()],
            site: ['required', 'string', 'max:120'],
            action: ['required', 'in:start,stop'],
            confirm: ['nullable', 'string', 'max:120'],
            wait: ServerWork.waitRules(),
        } as never);
        const machine = await context.machine(data.machine);
        const site = ExistingSites.available(machine) ? ExistingSites.find(machine, String(data.site)) : null;
        if (site === null) throw new ToolError('There’s no site ' + String(data.site) + ' on ' + machine.name + '. list_site_traffic lists them.');
        if (!DaemonJobQueue.canCountAnySite(machine)) throw new ToolError(String(ExistingSites.updateNote(machine) ?? ''));
        if (!site.editable) {
            throw new ToolError(
                site.container !== null
                    ? `This site’s server runs in the container ${site.container}, so ServerOS won’t change its config. Turn on its access log in the container’s config instead. Nothing was changed.`
                    : 'This site’s config isn’t a file ServerOS can change. Nothing was changed.',
            );
        }
        const add = data.action === 'start';
        if (add === site.copy) throw new ToolError((add ? 'ServerOS already logs this site.' : 'ServerOS hasn’t added anything to this site’s config.') + ' Nothing was changed.');
        const apply = filled(data.confirm ?? null);
        if (apply) {
            ServerWork.confirm(data, site.site, 'site');
            await ServerWork.throttle(context, 'traffic-logging', 10);
        }
        let job = await this.work.queue(context, machine, 'traffic_logging', { type: 'traffic_logging', site: site.site, action: add ? 'add' : 'remove', apply }, 180);
        if (apply) {
            await context.record('machine.traffic_logging', machine.name, machine, { site: ExistingSites.label(site), action: add ? 'add' : 'remove' });
        } else {
            // Only asks the machine what it would change.
            AuditContext.nothingChanged();
        }
        job = await context.waitForJob(job, Math.trunc(Number(data.wait ?? 0)));

        return {
            machine: { id: machine.id, name: machine.name },
            site: site.site,
            applied: apply,
            job: await Present.job(job),
            note: apply
                ? 'The machine is making the change. get_job shows how it went; new requests show up in get_site_traffic within a couple of minutes.'
                : 'Nothing was changed. get_job shows the lines it would ' + (add ? 'add' : 'take out') + '; call again with confirm set to the site’s key to make the change.',
        };
    }
}
