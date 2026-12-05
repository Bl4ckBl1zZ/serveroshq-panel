/** App\Mcp\Tools\Workflow\CreateWorkflow (create_workflow). */
import { Rule } from '@/server/laravel/validation';
import { blank } from '@/server/laravel/validation/support';
import { trim } from '@/server/laravel/php';
import type { Workflow } from '@/server/models/Workflow';
import { WorkflowTemplates } from '@/server/support/Workflows/WorkflowTemplates';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool } from '../../Tool';
import { ToolError } from '../../ToolError';
import { WorkflowView } from './WorkflowView';
import { Workflows } from './Workflows';

const keys = () => WorkflowTemplates.list().map((t) => t.key);

export class CreateWorkflow extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Workflow\\CreateWorkflow';

    name(): string {
        return 'create_workflow';
    }

    title(): string {
        return 'Create a workflow';
    }

    description(): string {
        return (
            'Creates a workflow from a template (list_workflow_templates; “blank” is just a trigger you run by hand), as the dashboard’s “New workflow” does. It starts off (enabled false): nothing runs until it’s turned on. ' +
            'Templates fill in the workspace’s first machine, managed service, deployed app and monitor; check the returned `problems` and `hints`, fix them (and adapt the steps) with update_workflow, then turn it on with update_workflow enabled true. ' +
            'name replaces the template’s name. Needs a plan that includes workflows; a workspace can have ' +
            Workflows.LIMIT +
            ' workflows. Returns the workflow as get_workflow does.'
        );
    }

    override inputSchema(): JsonSchema {
        return Schema.object(
            {
                template: Schema.string('The template’s key.', keys()),
                name: Schema.string('A name for it (up to 80 characters). Default: the template’s name.', null, 80),
            },
            ['template'],
        );
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(
            args,
            {
                template: ['required', 'string', Rule.in(keys())],
                name: ['sometimes', 'nullable', 'string', 'max:80'],
            },
            { 'template.in': 'The template must be one of: ' + keys().join(', ') + '.' },
        );

        const workspace = context.workspace;
        if (!workspace.hasAutomations()) {
            throw new ToolError('Workflows aren’t included in this workspace’s plan. Choose a plan that includes them to use them.');
        }
        if ((await workspace.workflows().count()) >= Workflows.LIMIT) {
            throw new ToolError('A workspace can have ' + Workflows.LIMIT + ' workflows.');
        }

        const template = await WorkflowTemplates.build(data.template as string, workspace);
        const trigger = template.graph.nodes.find((n) => n.kind === 'trigger');
        const rules = (trigger?.rules ?? {}) as Record<string, unknown>;
        const workflow = (await workspace.workflows().create({
            name: !blank(data.name ?? null) ? trim(data.name as string) : template.name,
            graph: template.graph,
            trigger: String(rules.event ?? 'manual'),
            run_as: context.user.id,
            enabled: false,
        })) as Workflow;
        if (workflow.trigger === 'webhook') {
            workflow.rotateWebhook();
            await workflow.save();
        }
        await context.record('workflow.add', workflow.name);

        await workflow.refresh();
        const view = await WorkflowView.full(workflow, context, null, 0);

        return {
            workflow: view,
            note:
                `Created “${workflow.name}”. It’s off.` +
                ((view.problems as unknown[]).length === 0
                    ? ' Its steps are filled in: review them, then turn it on with update_workflow (enabled true), or try it with run_workflow.'
                    : ' Fix its problems with update_workflow before turning it on.'),
        };
    }
}
