/** App\Mcp\Tools\Deploy\ListSiteTraffic (list_site_traffic). */
import { ExistingSites } from '@/server/support/Traffic/ExistingSites';
import { SiteTraffic } from '@/server/support/Traffic/SiteTraffic';
import { TrafficSwitch } from '@/server/support/Traffic/TrafficSwitch';
import type { McpContext } from '../../McpContext';
import { DeployTool } from './DeployTool';
import { Deploys } from './Deploys';

export class ListSiteTraffic extends DeployTool {
    static override phpClass = 'App\\Mcp\\Tools\\Deploy\\ListSiteTraffic';
    protected readonly toolName = 'list_site_traffic';

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(args, { machine: ['required', Deploys.reference()] } as never);
        const machine = await context.machine(data.machine);
        const collecting = await TrafficSwitch.on(machine);
        const blocked = await TrafficSwitch.blocked(machine);

        return {
            machine: { id: machine.id, name: machine.name },
            collecting,
            blocked,
            countsWebServerSites: ExistingSites.available(machine),
            sites: (await SiteTraffic.sites(machine)).map((row) => ({ ...row, url: row.url === null ? null : context.url(row.url) })),
            note: blocked !== null ? blocked : !collecting ? 'The machine doesn’t count traffic. Turn it on in the machine’s settings, under Traffic.' : null,
        };
    }
}
