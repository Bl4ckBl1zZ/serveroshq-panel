/** App\Mcp\Tools\StatusPage\GetFleetStatusPage (get_fleet_status_page). */
import type { Machine } from '@/server/models/Machine';
import { Monitor } from '@/server/models/Monitor';
import type { StatusPage } from '@/server/models/StatusPage';
import { Edition } from '@/server/support/Edition';
import { FleetStatusReport } from '@/server/support/StatusPages/FleetStatusReport';
import type { McpContext } from '../../McpContext';
import { Tool } from '../../Tool';
import { StatusPages } from './StatusPages';

export class GetFleetStatusPage extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\StatusPage\\GetFleetStatusPage';

    name(): string {
        return 'get_fleet_status_page';
    }

    title(): string {
        return 'Get the fleet status page';
    }

    description(): string {
        return (
            'Returns the workspace’s fleet status page, one page at /status/{slug} with a section for each machine it covers (a Scale feature), like Settings → Status page: its settings (enabled, live, public, slug, title, description, notice, showUptime, and whether it covers every machine, including ones connected later, or a chosen list), the page, badge and JSON URLs, ' +
            'the connected machines with whether each is on the page and whether it has its own status page settings (those pick which of its services show here, and under what names; a machine without them shows everything it runs), and `preview`, what the page shows right now. ' +
            'On the fleet page each machine is one section; a machine’s own sections show as a suffix on the name, like “Shop (Web)”. If there’s no fleet page yet, `exists` is false and this is the draft. Change it with update_fleet_status_page; organise a machine’s part with arrange_status_page.'
        );
    }

    async handle(context: McpContext): Promise<Record<string, unknown>> {
        const workspace = context.workspace;
        const page = await StatusPages.fleetPage(context);
        const covered = (page.machines ?? null) as number[] | null;
        const listed = (page.monitors ?? []) as number[];

        const machines: Record<string, unknown>[] = [];
        for (const machine of (await workspace.machines().whereNotNull('uid').with('statusPage').orderBy('name').get()) as Machine[]) {
            machines.push({
                id: machine.id,
                name: machine.name,
                online: machine.isOnline(),
                onPage: covered === null || covered.includes(machine.id),
                hasOwnSettings: (await machine.related<StatusPage | null>('statusPage')) !== null,
            });
        }

        const monitors = ((await Monitor.query().where('workspace_id', workspace.id).whereNull('machine_id').orderBy('name').get()) as Monitor[]).map((monitor) => ({
            id: monitor.id,
            name: monitor.name,
            paused: monitor.paused,
            onPage: listed.includes(monitor.id),
        }));

        return {
            planAllows: workspace.hasFleetStatusPage(),
            page: await StatusPages.fleetSettings(page),
            machines,
            monitors,
            components: await FleetStatusReport.components(page),
            preview: StatusPages.preview(await new FleetStatusReport(page).toArray()),
            settingsUrl: context.url('/settings/status-page'),
            note: !workspace.hasFleetStatusPage()
                ? Edition.selfHosted()
                    ? 'One status page for every machine needs a ServerOS license (Settings › License). Each machine can still have its own (list_status_pages).'
                    : 'One status page for every machine comes with Scale. On Pro, each machine can have its own (list_status_pages).'
                : !page.exists
                  ? 'There’s no fleet page yet: these are the settings it would start with. update_fleet_status_page creates it.'
                  : !page.enabled
                    ? 'The fleet page is switched off: visitors get “not found”.'
                    : null,
        };
    }
}
