/** App\Mcp\Tools\StatusPage\GetStatusPage (get_status_page). */
import { StatusReport } from '@/server/support/StatusPages/StatusReport';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { Tool } from '../../Tool';
import { StatusPages } from './StatusPages';

export class GetStatusPage extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\StatusPage\\GetStatusPage';

    name(): string {
        return 'get_status_page';
    }

    title(): string {
        return 'Get a machine’s status page';
    }

    description(): string {
        return (
            'Returns a machine’s status page in full, like the Status page tab of its settings: its settings (enabled, live, public, slug, title, description, notice, includeNew, showUptime, the page, badge, JSON and feed URLs, and subscribers: how many people confirmed email updates); ' +
            'every service from the latest scan with whether the page shows it (`shown`), the name it’s given there (`label`, null for the `suggested` name), its section, the name the panel uses (`panelName`), its app, and `retired` for an old app version kept for rollback (usually best hidden); ' +
            'every monitor on the machine (key monitor:<id>), which lead the page; the sections, which are the service groups with services on this machine, in the order the page shows them (by name, ungrouped services last); and `preview`, what the page shows right now (headline, sections with their components, statuses, uptime). ' +
            'If the machine has no page yet, `exists` is false and this is the draft its settings start from. Use update_status_page to change settings and arrange_status_page to organise it into sections.'
        );
    }

    override inputSchema(): JsonSchema {
        return Schema.object({ machine: Schema.machine() }, ['machine']);
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(args, { machine: ['required', StatusPages.reference()] } as never);
        const machine = await context.machine(data.machine);
        const page = await StatusPages.machinePage(context, machine);
        const report = new StatusReport(page);
        const workspace = context.workspace;

        return {
            machine: { id: machine.id, name: machine.name, online: machine.isOnline() },
            planAllows: workspace.hasStatusPages(),
            page: await StatusPages.settings(page),
            services: await StatusPages.serviceRows(page),
            monitors: await StatusPages.monitorRows(page, report),
            sections: await StatusPages.groups(machine, report),
            preview: StatusPages.preview(await report.toArray()),
            settingsUrl: context.url(`/machines/${machine.id}/settings/status`),
            note: !workspace.hasStatusPages()
                ? 'Status pages come with Pro and Scale; this workspace’s plan doesn’t include them, so the page can’t be published.'
                : !page.exists
                  ? 'This machine has no status page yet: these are the settings it would start with. update_status_page or arrange_status_page creates it.'
                  : !page.enabled
                    ? 'The page is switched off: visitors get “not found”.'
                    : null,
        };
    }
}
