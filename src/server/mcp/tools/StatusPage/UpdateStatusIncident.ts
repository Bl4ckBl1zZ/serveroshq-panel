/** App\Mcp\Tools\StatusPage\UpdateStatusIncident (update_status_incident). */
import { Validator } from '@/server/laravel/validation';
import type { Machine } from '@/server/models/Machine';
import { StatusIncident } from '@/server/models/StatusIncident';
import { StatusIncidents } from '@/server/support/StatusPages/StatusIncidents';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool } from '../../Tool';
import { ToolError } from '../../ToolError';

export class UpdateStatusIncident extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\StatusPage\\UpdateStatusIncident';

    name(): string {
        return 'update_status_incident';
    }

    title(): string {
        return 'Update a status page incident';
    }

    description(): string {
        return 'Posts an update on an incident written for the status pages (list_status_incidents shows them), as “Post update” does: `state` (investigating, identified, monitoring, or resolved to close it; any other state on a resolved one opens it again) and a `message` (≤5000) visitors read. `impact` (degraded, partial or major) changes how bad it’s marked. Visitors see it straight away, so check the wording with the person first. Noted in the activity log. Returns the incident with its updates.';
    }

    override inputSchema(): JsonSchema {
        return Schema.object(
            {
                incident: Schema.integer('The incident’s id, from list_status_incidents.', 1),
                state: Schema.string('Where it stands now.', [...StatusIncident.STATES]),
                message: Schema.string('What visitors read (≤5000).', null, 5000),
                impact: Schema.string('Change how bad it’s marked.', [...StatusIncident.IMPACTS]),
            },
            ['incident', 'state', 'message'],
        );
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    override idempotent(): boolean {
        return false;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const found = (await context.workspace
            .statusIncidents()
            .find(Math.trunc(Number(args.incident ?? 0)) || 0)) as StatusIncident | null;
        if (found === null) {
            throw new ToolError('No incident with that id in this workspace. list_status_incidents shows them.');
        }
        const validator = Validator.make(args, StatusIncidents.updateRules() as never);
        if (await validator.fails()) {
            throw new ToolError('Invalid arguments: ' + validator.errors().all().join(' '));
        }
        const data = (await validator.validated()) as Record<string, unknown>;

        const incident = await StatusIncidents.update(found, context.user, String(data.state), String(data.message), (data.impact as string | null | undefined) ?? null);
        await context.record(StatusIncidents.action(String(data.state)), incident.title, await incident.related<Machine | null>('machine'));
        await incident.load('updates', 'machine');

        return { incident: { ...(await incident.toReport(true)), machineId: incident.machine_id } };
    }
}
