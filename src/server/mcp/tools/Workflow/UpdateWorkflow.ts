/** App\Mcp\Tools\Workflow\UpdateWorkflow (update_workflow). */
import { trim } from '@/server/laravel/php';
import { blank } from '@/server/laravel/validation/support';
import { phpTruthy } from '@/server/support/Ai/php';
import { AgentAccess } from '@/server/support/Workflows/AgentAccess';
import { WorkflowSchedule } from '@/server/support/Workflows/WorkflowSchedule';
import { WorkflowSteps } from '@/server/support/Workflows/WorkflowSteps';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool } from '../../Tool';
import { ToolError } from '../../ToolError';
import { GraphInput } from './GraphInput';
import { WorkflowView } from './WorkflowView';
import { Workflows } from './Workflows';

const has = (data: Record<string, unknown>, key: string) => Object.prototype.hasOwnProperty.call(data, key);

export class UpdateWorkflow extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Workflow\\UpdateWorkflow';

    name(): string {
        return 'update_workflow';
    }

    title(): string {
        return 'Change a workflow, or turn it on or off';
    }

    description(): string {
        return (
            'Saves a workflow as the dashboard’s editor does. Give any of: name, description (empty clears it), enabled (true turns it on, so it runs on its own when its trigger fires; false turns it off), and graph, which REPLACES the whole graph: send every node and edge to keep (start from get_workflow’s graph; get_workflow_reference describes kinds, ports and rules). What you leave out stays as it is. ' +
            'Steps that still need something (a machine, a service, a monitor…) can be saved while it’s off: they come back in `problems`. It can only be turned on, or stay on, with no problems, and on a plan that includes workflows. ' +
            'Saving makes you the one its machine steps run as (with your permissions), and moves a schedule’s next run; a webhook trigger gets its secret URL (shown only in the dashboard). ' +
            'A workflow with a command step needs two-factor authentication on, and a connection allowed to run commands. Saved over a connection that isn’t, its redeploy and promote steps fail for an app that can control Docker on its machine (its repository’s own Compose file, or the Docker socket) until it is saved from the dashboard again. Turning one on means it will act on machines by itself (restart, stop, deploy, run commands): say what it will do and check with the person first. Changing its steps sets its agent access back to off: only a person can let agents run it again, in its editor. Returns the saved workflow as get_workflow does, and what changed.'
        );
    }

    override inputSchema(): JsonSchema {
        const object = (properties: Record<string, JsonSchema>, required: string[], description: string): JsonSchema => ({
            type: 'object',
            description,
            properties,
            required,
        });

        return Schema.object(
            {
                workflow: Workflows.workflowSchema(),
                name: Schema.string('A new name (up to 80 characters).', null, 80),
                description: Schema.string('A new description (up to 280 characters); empty to clear it.', null, 280),
                enabled: Schema.boolean('true to turn it on (it must have no problems), false to turn it off.'),
                graph: object(
                    {
                        nodes: Schema.array(
                            object(
                                {
                                    id: Schema.string('Your id for the step: letters, digits, “-” and “_”.', null, 64),
                                    kind: Schema.string('What the step does.', Object.keys(WorkflowSteps.PORTS)),
                                    title: Schema.string('Its title on the canvas (default: the kind’s).', null, 80),
                                    description: Schema.string('A line under the title (default: the kind’s).', null, 280),
                                    rules: { type: 'object', description: 'Its settings, by name: strings, numbers, booleans or null (see get_workflow_reference).' },
                                    x: { type: 'number', description: 'Canvas position (optional; laid out if left out).' },
                                    y: { type: 'number', description: 'Canvas position (optional).' },
                                },
                                ['id', 'kind'],
                                'A step.',
                            ),
                            'Every step, the trigger included.',
                            WorkflowSteps.MAX_NODES,
                        ),
                        edges: Schema.array(
                            object(
                                {
                                    source: Schema.string('The id of the step it leaves.', null, 64),
                                    port: Schema.string('Which way out of the source (default out).', ['out', 'failed', 'true', 'false']),
                                    target: Schema.string('The id of the step it leads to.', null, 64),
                                    id: Schema.string('Optional id.', null, 64),
                                },
                                ['source', 'target'],
                                'A connection.',
                            ),
                            'Every connection between steps.',
                            WorkflowSteps.MAX_EDGES,
                        ),
                    },
                    ['nodes'],
                    'The whole graph, replacing what’s there.',
                ),
            },
            ['workflow'],
        );
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    override idempotent(): boolean {
        return true;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(args, {
            workflow: ['required', Workflows.reference()],
            name: ['sometimes', 'required', 'string', 'max:80'],
            description: ['sometimes', 'nullable', 'string', 'max:280'],
            enabled: ['sometimes', 'boolean'],
            graph: ['sometimes', 'array'],
        });
        if (!has(data, 'name') && !has(data, 'description') && !has(data, 'enabled') && !has(data, 'graph')) {
            throw new ToolError('Give what to change: name, description, enabled or graph.');
        }

        const workspace = context.workspace;
        const workflow = await Workflows.find(context, data.workflow);
        const graph = WorkflowSteps.clean(has(data, 'graph') ? GraphInput.prepare(args.graph) : workflow.graph);
        const problems = await WorkflowSteps.problems(graph, workspace);
        const enabled = phpTruthy(data.enabled ?? workflow.enabled);

        if (enabled && !workspace.hasAutomations()) {
            throw new ToolError('Workflows aren’t included in this workspace’s plan. Choose a plan that includes them to turn one on.' + (workflow.enabled ? ' To save it, turn it off too (enabled false).' : ''));
        }
        if (enabled && Object.keys(problems).length > 0) {
            throw new ToolError(
                'Fix the steps marked with a warning before turning it on. ' +
                    Workflows.problemText(Workflows.problems(problems, graph)) +
                    (workflow.enabled && !has(data, 'enabled') ? ' It’s on, so it stays on only with no problems: to save it as a draft, pass enabled false.' : ''),
            );
        }
        Workflows.requireCommands(context, graph, 'saving');
        if (WorkflowSteps.hasCommand(graph) && !context.user.hasEnabledTwoFactorAuthentication()) {
            throw new ToolError('Workflows that run commands run them as you, so turn on two-factor authentication first.');
        }

        const trigger = graph.nodes.find((n) => n.kind === 'trigger');
        const rules = (trigger?.rules ?? {}) as Record<string, unknown>;
        const event = String(rules.event ?? 'manual');
        const wasEnabled = workflow.enabled;
        const before = {
            name: workflow.name,
            description: workflow.description,
            enabled: workflow.enabled,
            graph: JSON.stringify(WorkflowSteps.clean(workflow.graph)),
        };

        workflow.fill({
            name: has(data, 'name') ? trim(data.name as string) : workflow.name,
            description: has(data, 'description') ? (!blank(data.description) ? trim(data.description as string) : null) : workflow.description,
            enabled,
            graph,
            trigger: event,
            run_as: context.user.id,
            next_run_at: event === 'schedule' ? WorkflowSchedule.next(rules) : null,
        });
        if (event === 'webhook' && workflow.webhook_token === null) {
            workflow.rotateWebhook();
        }
        // Steps changed through a connection are new to the person who let agents run the old ones.
        const closed = before.graph !== JSON.stringify(graph) && workflow.agent_access !== AgentAccess.OFF;
        if (closed) {
            workflow.agent_access = AgentAccess.OFF;
        }
        await workflow.save();

        await context.record(enabled && !wasEnabled ? 'workflow.enable' : !enabled && wasEnabled ? 'workflow.disable' : 'workflow.update', workflow.name);

        const changed = Object.entries({
            name: before.name !== workflow.name,
            description: before.description !== workflow.description,
            enabled: before.enabled !== workflow.enabled,
            graph: before.graph !== JSON.stringify(graph),
        })
            .filter(([, v]) => v)
            .map(([k]) => k);
        await workflow.refresh();
        const view = await WorkflowView.full(workflow, context, null, 0);
        const words = (view.trigger as { words: string }).words;

        let note: string;
        if (enabled && !wasEnabled) note = `“${workflow.name}” is on: it runs when its trigger fires (${words}).`;
        else if (!enabled && wasEnabled) note = `“${workflow.name}” is off: it won’t run on its own.`;
        else if ((view.problems as unknown[]).length > 0) note = `Saved “${workflow.name}”, still off: fix its problems before turning it on.`;
        else note = `Saved “${workflow.name}”.` + (enabled ? '' : ' It’s off; turn it on with enabled true.');
        if (closed) note += ' Its steps changed, so agents may no longer run it until a person allows it again in its editor.';

        return { changed, workflow: view, note };
    }
}
