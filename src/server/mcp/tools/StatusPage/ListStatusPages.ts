/** App\Mcp\Tools\StatusPage\ListStatusPages (list_status_pages). */
import type { Machine } from '@/server/models/Machine';
import type { StatusPage } from '@/server/models/StatusPage';
import type { WorkspaceStatusPage } from '@/server/models/WorkspaceStatusPage';
import { Edition } from '@/server/support/Edition';
import { StatusReport } from '@/server/support/StatusPages/StatusReport';
import type { McpContext } from '../../McpContext';
import { Present } from '../../Present';
import { Schema, type JsonSchema } from '../../Schema';
import { Tool } from '../../Tool';
import { StatusPages } from './StatusPages';

export class ListStatusPages extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\StatusPage\\ListStatusPages';

    name(): string {
        return 'list_status_pages';
    }

    title(): string {
        return 'List status pages';
    }

    description(): string {
        return (
            'Lists the workspace’s status pages: for each machine (by name), whether it has a page (`exists`), whether it’s switched on (`enabled`) and actually served (`live`: on, on a plan that has status pages), public or members-only, its address (slug, URL, badge and JSON URLs), title, how many services and monitors it shows and its headline right now; ' +
            'and the workspace’s fleet page, one page with a section per machine (on plans that include it). Machines without a page are listed with exists false. ' +
            'Use get_status_page for one machine’s page in full and get_fleet_status_page for the fleet page.'
        );
    }

    override inputSchema(): JsonSchema {
        return Schema.object({
            only_existing: Schema.boolean('Leave out machines that have no status page.'),
            limit: Schema.integer('At most this many machines (default 100).', 1, 500),
        });
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(args, {
            only_existing: ['sometimes', 'boolean'],
            limit: ['sometimes', 'integer', 'min:1', 'max:500'],
        });
        const workspace = context.workspace;

        const query = () => {
            const q = workspace.machines();
            if (data.only_existing ?? false) q.whereHas('statusPage');

            return q;
        };
        const total = await query().count();
        const machines = (await query()
            .with('statusPage', 'serviceGroups')
            .orderBy('name')
            .limit(Number(data.limit ?? 100))
            .get()) as Machine[];

        const rows: Record<string, unknown>[] = [];
        for (const machine of machines) {
            machine.setRelation('workspace', context.workspace);
            const page = await machine.related<StatusPage | null>('statusPage');
            const row = {
                machine: { id: machine.id, name: machine.name, status: Present.connection(machine) },
                exists: page !== null,
                enabled: Boolean(page?.enabled),
                live: page !== null && (await page.live()),
            };
            if (page === null) {
                rows.push({ ...row, settingsUrl: context.url(`/machines/${machine.id}/settings/status`) });
                continue;
            }

            page.setRelation('machine', machine);
            const report = new StatusReport(page);
            const services = await report.services();
            const monitors = await report.monitors();

            rows.push({
                ...row,
                public: Boolean(page.public),
                slug: page.slug,
                title: page.title || machine.name,
                ...StatusPages.addresses(page.slug),
                shows: {
                    services: services.length,
                    monitors: monitors.length,
                    sections: new Set(services.map((s) => s.group).filter((g) => g !== null && g !== '')).size,
                },
                overall: await report.overall(
                    services.map((s) => s.status),
                    monitors.map((m) => m.status),
                ),
                notice: page.notice ? { text: page.notice, kind: page.notice_kind ?? 'info' } : null,
                updatedAt: page.updated_at?.toIso8601String() ?? null,
                settingsUrl: context.url(`/machines/${machine.id}/settings/status`),
            });
        }

        const fleet = (await workspace.fleetStatusPage().first()) as WorkspaceStatusPage | null;
        fleet?.setRelation('workspace', workspace);
        const available = workspace.hasFleetStatusPage();

        return {
            planAllows: {
                statusPages: workspace.hasStatusPages(),
                fleetStatusPage: available,
            },
            machines: rows,
            total,
            truncated: total > rows.length,
            fleet:
                fleet === null
                    ? {
                          exists: false,
                          available,
                          note: available
                              ? 'No fleet page yet: update_fleet_status_page makes one.'
                              : Edition.selfHosted()
                                ? 'One status page for every machine needs a ServerOS license (Settings › License).'
                                : 'One status page for every machine isn’t included in this workspace’s plan.',
                          settingsUrl: context.url('/settings/status-page'),
                      }
                    : {
                          exists: true,
                          available,
                          enabled: Boolean(fleet.enabled),
                          live: await fleet.live(),
                          public: Boolean(fleet.public),
                          slug: fleet.slug,
                          title: fleet.title || workspace.name,
                          ...StatusPages.addresses(fleet.slug),
                          everyMachine: fleet.machines === null || fleet.machines === undefined,
                          machines: fleet.machines ?? null,
                          settingsUrl: context.url('/settings/status-page'),
                      },
        };
    }
}
