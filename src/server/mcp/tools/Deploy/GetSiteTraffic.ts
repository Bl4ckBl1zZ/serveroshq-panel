/** App\Mcp\Tools\Deploy\GetSiteTraffic (get_site_traffic). */
import { Rule } from '@/server/laravel/validation';
import type { Machine } from '@/server/models/Machine';
import { blank, filled } from '@/server/support/Deploys/php';
import { ExistingSites } from '@/server/support/Traffic/ExistingSites';
import { SiteTraffic } from '@/server/support/Traffic/SiteTraffic';
import type { McpContext } from '../../McpContext';
import { ToolError } from '../../ToolError';
import { DeployTool } from './DeployTool';
import { Deploys } from './Deploys';

const NOT_COUNTING = 'The machine doesn’t count traffic. Turn it on in the machine’s settings, under Traffic.';
const NO_VISITS = 'No visits counted in this range yet. They show up within a couple of minutes of the first one.';

export class GetSiteTraffic extends DeployTool {
    static override phpClass = 'App\\Mcp\\Tools\\Deploy\\GetSiteTraffic';
    protected readonly toolName = 'get_site_traffic';

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(args, {
            machine: ['required', Deploys.reference()],
            app: ['required_without:site', 'nullable', Deploys.reference()],
            site: ['nullable', 'string', 'max:120'],
            range: ['nullable', 'string', Rule.in(Object.keys(SiteTraffic.RANGES))],
        } as never);
        const machine = await context.machine(data.machine);
        const range = String(data.range ?? '24h');
        if (filled(data.site ?? null) && blank(data.app ?? null)) return this.existing(context, machine, String(data.site), range);

        const app = await Deploys.appName(context, machine, data.app);
        const state = await SiteTraffic.state(machine, app, await SiteTraffic.domains(machine, app));
        const report = await SiteTraffic.report(machine, app, range);

        return {
            app,
            machine: { id: machine.id, name: machine.name },
            ...state,
            ...report,
            pageUrl: context.url(`/machines/${machine.id}/services/app:${app}/traffic`),
            note:
                state.blocked !== null
                    ? state.blocked
                    : !state.collecting
                      ? NOT_COUNTING
                      : state.domain === null
                        ? 'The app has no domain, so the proxy doesn’t serve it and there’s no traffic to count.'
                        : !report.hasData
                          ? NO_VISITS
                          : null,
        };
    }

    /** A site of the machine's own web server. */
    private async existing(context: McpContext, machine: Machine, key: string, range: string): Promise<Record<string, unknown>> {
        const site = ExistingSites.available(machine) ? ExistingSites.find(machine, key) : null;
        if (site === null) throw new ToolError('There’s no site ' + key + ' on ' + machine.name + '. list_site_traffic lists the ones it counts.');
        const state = await ExistingSites.state(machine, site);
        const report = await SiteTraffic.reportSite(machine, site.site, range);
        const url = ExistingSites.url(machine, site);
        const canChange = Boolean(state.existing.canChange);

        return {
            machine: { id: machine.id, name: machine.name },
            ...state,
            ...report,
            pageUrl: url === null ? null : context.url(url),
            note:
                state.blocked !== null
                    ? state.blocked
                    : !state.collecting
                      ? NOT_COUNTING
                      : site.unlogged === 'off'
                        ? ExistingSites.where(site) +
                          ' writes no access log for this site, so there’s nothing to count.' +
                          (canChange ? ' change_site_logging can add a log of ServerOS’s own to its config.' : site.container !== null ? ' Turn on its access log in the container’s config.' : '')
                        : site.unlogged === 'elsewhere'
                          ? 'This site’s log goes to syslog or the journal, which ServerOS can’t read. Point it at a file to count its visits.'
                          : !report.hasData
                            ? NO_VISITS
                            : null,
        };
    }
}
