/** App\Mcp\Tools\StatusPage\ListStatusIncidents (list_status_incidents). */
import { sql } from 'kysely';
import type { StatusIncident } from '@/server/models/StatusIncident';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { Tool } from '../../Tool';

export class ListStatusIncidents extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\StatusPage\\ListStatusIncidents';

    name(): string {
        return 'list_status_incidents';
    }

    title(): string {
        return 'List status page incidents';
    }

    description(): string {
        return 'Lists the incidents written for the workspace’s status pages (not the outages monitors find on their own), open ones first, then ones resolved in the last 14 days: id, title, impact (degraded, partial or major), state (investigating, identified, monitoring or resolved), the machine it’s about (null: the workspace page only), when it started and was resolved, and its updates, newest first. One about a machine shows on that machine’s page and on the workspace’s page. post_status_incident posts one; update_status_incident adds an update or resolves it.';
    }

    override inputSchema(): JsonSchema {
        return Schema.object({ open: Schema.boolean('true: only open incidents.') });
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(args, { open: ['sometimes', 'boolean'] });

        const query = context.workspace.statusIncidents().scope('shown');
        if (data.open ?? false) query.whereNull('resolved_at');
        const incidents = (await query.with('updates', 'machine').orderBy(sql`resolved_at is null`, 'desc').latest('started_at').limit(50).get()) as StatusIncident[];

        const rows: Record<string, unknown>[] = [];
        for (const incident of incidents) rows.push({ ...(await incident.toReport(true)), machineId: incident.machine_id });

        return {
            incidents: rows,
            settingsUrl: context.url('/settings/status-page'),
        };
    }
}
