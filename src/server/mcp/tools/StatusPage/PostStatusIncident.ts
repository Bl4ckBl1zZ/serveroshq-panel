/** App\Mcp\Tools\StatusPage\PostStatusIncident (post_status_incident). */
import { Validator } from '@/server/laravel/validation';
import { StatusIncident } from '@/server/models/StatusIncident';
import { StatusIncidents } from '@/server/support/StatusPages/StatusIncidents';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool } from '../../Tool';
import { ToolError } from '../../ToolError';

export class PostStatusIncident extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\StatusPage\\PostStatusIncident';

    name(): string {
        return 'post_status_incident';
    }

    title(): string {
        return 'Post a status page incident';
    }

    description(): string {
        return 'Posts an incident on the status pages, in the workspace’s own words, as “Post incident” in Settings › Status page does: `title` (≤120, what’s wrong, like “Checkout is failing”), `impact` (degraded, partial or major: an open incident makes the page’s headline at least that bad), `state` (investigating, identified or monitoring) and a first `message` (≤5000). With `machine` (id or name) it shows on that machine’s page and the workspace’s; without, on the workspace’s page only. Visitors see it straight away, so check the wording with the person first. Follow up with update_status_incident. Noted in the activity log. Returns the incident.';
    }

    override inputSchema(): JsonSchema {
        return Schema.object(
            {
                title: Schema.string('What’s wrong, like “Checkout is failing” (≤120).', null, 120),
                impact: Schema.string('How bad it is.', [...StatusIncident.IMPACTS]),
                state: Schema.string('Where it stands.', ['investigating', 'identified', 'monitoring']),
                message: Schema.string('The first update visitors read (≤5000).', null, 5000),
                machine: Schema.machine('The machine it’s about: its id or name. Leave out for the workspace’s page only.'),
            },
            ['title', 'impact', 'state', 'message'],
        );
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    override idempotent(): boolean {
        return false;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const machine = args.machine !== undefined && args.machine !== null && args.machine !== '' ? await context.machine(args.machine) : null;
        const validator = Validator.make({ ...args, machine_id: machine?.id ?? null }, StatusIncidents.openRules(context.workspace) as never);
        if (await validator.fails()) {
            throw new ToolError('Invalid arguments: ' + validator.errors().all().join(' '));
        }
        const data = (await validator.validated()) as Record<string, unknown>;

        const incident = await StatusIncidents.open(context.workspace, machine, context.user, String(data.title), String(data.impact), String(data.state), String(data.message));
        await context.record(StatusIncidents.action(incident.state, true), incident.title, machine);
        await incident.load('updates', 'machine');

        return { incident: { ...(await incident.toReport(true)), machineId: incident.machine_id } };
    }
}
