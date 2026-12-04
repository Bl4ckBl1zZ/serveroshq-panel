/** App\Mcp\Tools\StatusPage\PreviewStatusPage (preview_status_page). */
import type { StatusPage } from '@/server/models/StatusPage';
import { WorkspaceStatusPage } from '@/server/models/WorkspaceStatusPage';
import { Edition } from '@/server/support/Edition';
import { FleetStatusReport } from '@/server/support/StatusPages/FleetStatusReport';
import { type Overall, type Report, StatusReport } from '@/server/support/StatusPages/StatusReport';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { Tool } from '../../Tool';
import { ToolError } from '../../ToolError';
import { StatusPages } from './StatusPages';

export class PreviewStatusPage extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\StatusPage\\PreviewStatusPage';

    name(): string {
        return 'preview_status_page';
    }

    title(): string {
        return 'Preview a status page';
    }

    description(): string {
        return (
            'Shows what a status page shows visitors right now, built exactly as /status/{slug} builds it: the title, description and notice, the headline (`overall`: operational, degraded, down or unknown, with its words, like “Partial outage”), whether the machine is reporting, the average uptime, ' +
            'each section in order with its worst status and whether it starts folded (long pages fold sections that are all operational), each component’s name, status, uptime and response time, and the last two weeks’ incidents. `badge` is what the README badge says. ' +
            '`visitors` says who can see it: anyone, members only, or nobody yet (switched off, on a plan without status pages, or never made: then this is what it would show). ' +
            'Give `machine` for a machine’s page, or `fleet` true for the workspace’s fleet page. `include_days` adds the 90 days of uptime bars per component (long).'
        );
    }

    override inputSchema(): JsonSchema {
        return Schema.object({
            machine: Schema.machine('The machine whose page to preview: its id or name. Leave out with fleet.'),
            fleet: Schema.boolean('Preview the workspace’s fleet page instead of a machine’s.'),
            include_days: Schema.boolean('Add the day-by-day uptime (90 days) for each component.'),
        });
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(args, {
            machine: ['sometimes', StatusPages.reference()],
            fleet: ['sometimes', 'boolean'],
            include_days: ['sometimes', 'boolean'],
        } as never);
        const fleet = Boolean(data.fleet ?? false);
        if (fleet === (data.machine !== undefined && data.machine !== null)) {
            throw new ToolError('Give either machine (for its status page) or fleet: true (for the workspace’s fleet page).');
        }

        let page: StatusPage | WorkspaceStatusPage;
        let report: Report;
        let about: Record<string, unknown>;
        if (fleet) {
            page = await StatusPages.fleetPage(context);
            report = await new FleetStatusReport(page).toArray();
            about = { kind: 'fleet', machine: null };
        } else {
            const machine = await context.machine(data.machine);
            page = await StatusPages.machinePage(context, machine);
            report = await new StatusReport(page).toArray();
            about = { kind: 'machine', machine: { id: machine.id, name: machine.name } };
        }
        const live = page.exists && (await page.live());

        return {
            page: {
                ...about,
                exists: page.exists,
                enabled: Boolean(page.enabled),
                live,
                public: Boolean(page.public),
                slug: page.slug,
                ...StatusPages.addresses(page.slug),
            },
            visitors: await this.visitors(context, page),
            badge: live && page.public ? this.badge(report.overall) : null,
            report: StatusPages.preview(report, Boolean(data.include_days ?? false)),
        };
    }

    private async visitors(context: McpContext, page: StatusPage | WorkspaceStatusPage): Promise<string> {
        const fleet = page instanceof WorkspaceStatusPage;

        if (!page.exists) return 'Nobody: there’s no page yet (this is what one would show, from the default settings).';
        if (!page.enabled) return 'Nobody: the page is switched off, so its address answers “not found”.';
        if (!(await page.live())) {
            return (
                'Nobody: ' +
                (fleet ? (Edition.selfHosted() ? 'the fleet page needs a ServerOS license' : 'the fleet page needs Scale') : 'status pages need Pro or Scale') +
                ', so its address answers “not found”.'
            );
        }
        if (page.public) return 'Anyone with the link.';

        return `Only members of ${context.workspace.name}, signed in; anyone else gets “not found” (or the sign-in page).`;
    }

    private badge(overall: Overall): string {
        switch (overall.status) {
            case StatusReport.OPERATIONAL:
                return 'operational';
            case StatusReport.DEGRADED:
                return 'degraded';
            case StatusReport.DOWN:
                return overall.label === 'Major outage' ? 'major outage' : 'partial outage';
            default:
                return 'unknown';
        }
    }
}
