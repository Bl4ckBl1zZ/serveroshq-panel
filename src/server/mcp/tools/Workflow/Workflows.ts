/**
 * App\Mcp\Tools\Workflow\Workflows: finding a workflow or a run by reference, the confirm
 * check, and problems as the workflow tools return them.
 */
import { sql } from 'kysely';
import { Workflow } from '@/server/models/Workflow';
import { WorkflowRun } from '@/server/models/WorkflowRun';
import { WorkflowSteps, type Graph } from '@/server/support/Workflows/WorkflowSteps';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { ToolError } from '../../ToolError';

export interface Problem {
    step: string | null;
    title: string | null;
    problem: string;
}

const lower = (value: string) => value.toLowerCase();

export const Workflows = {
    phpClass: 'App\\Mcp\\Tools\\Workflow\\Workflows',

    LIMIT: 100,

    query(context: McpContext) {
        return Workflow.query().where('workspace_id', context.workspace.id);
    },

    async find(context: McpContext, reference: unknown): Promise<Workflow> {
        const ref = ['string', 'number', 'boolean'].includes(typeof reference) ? String(reference === false ? '' : reference === true ? '1' : reference).trim() : '';
        if (ref === '') {
            throw new ToolError('Say which workflow: its id or name. list_workflows shows them.');
        }

        if (/^\d+$/.test(ref)) {
            const workflow = (await Workflows.query(context).find(Number(ref))) as Workflow | null;
            if (workflow !== null) return workflow;
        }

        const matches = (await Workflows.query(context).whereRaw(sql`lower(name) = ${lower(ref)}`).get()) as Workflow[];
        if (matches.length === 1) return matches[0];
        if (matches.length > 1) {
            throw new ToolError(`Several workflows are called “${ref}”: ` + matches.map((w) => `#${w.id}`).join(', ') + '. Use the id.');
        }

        const close = await Workflows.query(context)
            .whereRaw(sql`lower(name) like ${'%' + lower(ref) + '%'}`)
            .orderBy('name')
            .limit(5)
            .pluck<string>('name');

        throw new ToolError(`No workflow “${ref}” in ${context.workspace.name}.` + (close.length > 0 ? ' Did you mean: ' + close.join(', ') + '?' : ' list_workflows shows them.'));
    },

    async run(context: McpContext, id: unknown, workflow: Workflow | null = null): Promise<WorkflowRun> {
        const stripped = typeof id === 'string' ? id.replace(/^#+/, '') : '';
        const number = typeof id === 'number' && Number.isInteger(id) ? id : typeof id === 'string' && /^\d+$/.test(stripped) ? parseInt(stripped, 10) : 0;
        const run =
            number > 0
                ? ((await WorkflowRun.query()
                      .whereIn('workflow_id', Workflows.query(context).select('id'))
                      .find(number)) as WorkflowRun | null)
                : null;
        if (run === null) {
            throw new ToolError(
                'No run #' + (number || '?') + ' of a workflow in ' + context.workspace.name + '. list_workflow_runs shows them (runs are kept ' + WorkflowRun.KEEP_DAYS + ' days).',
            );
        }
        if (workflow !== null && run.workflow_id !== workflow.id) {
            throw new ToolError(`Run #${run.id} isn’t a run of “${workflow.name}”.`);
        }

        return run;
    },

    confirm(args: Record<string, unknown>, workflow: Workflow, doing: string): void {
        const given = args.confirm ?? null;
        if (typeof given !== 'string' || given.trim() === '') {
            throw new ToolError(
                `Check with the person first: this ${doing} and can’t be undone. Then call again with confirm set to the workflow’s name exactly: “${workflow.name}”.`,
            );
        }
        if (given.trim() !== workflow.name) {
            throw new ToolError(`confirm doesn’t match. It must be the workflow’s name exactly: “${workflow.name}”. Nothing was changed.`);
        }
    },

    requireCommands(context: McpContext, graph: Graph, doing: string): void {
        if (WorkflowSteps.hasCommand(graph) && !context.allows(Scopes.COMMANDS)) {
            if (context.via === 'assistant') {
                throw new ToolError(
                    `This workflow runs commands inside containers, and Ask AI never saves or runs commands. Tell the person to ${doing} it in the dashboard's workflow editor.`,
                );
            }
            throw new ToolError(
                `This workflow runs commands inside containers, so ${doing} it needs a connection allowed to run commands. Reconnect and allow “Run commands” (it needs two-factor authentication), or do it in the dashboard.`,
            );
        }
    },

    problems(problems: Record<string, string>, graph: Graph): Problem[] {
        const titles = new Map<string, string>();
        for (const n of graph.nodes) titles.set(String(n.id), String(n.title !== '' ? n.title : n.kind));

        return Object.entries(problems).map(([id, problem]) => ({
            step: id === '' ? null : id,
            title: id === '' ? null : (titles.get(id) ?? null),
            problem,
        }));
    },

    problemText(problems: Problem[]): string {
        return problems.map((p) => (p.step === null ? '' : `${p.step} (“${p.title ?? ''}”): `) + p.problem).join(' ');
    },

    reference(): (attribute: string, value: unknown, fail: (message: string) => unknown) => void {
        return (attribute, value, fail) => {
            if (!(typeof value === 'string' && value.trim() !== '') && !(typeof value === 'number' && Number.isInteger(value))) {
                fail(`The ${attribute} must be an id or a name.`);
            }
        };
    },

    workflowSchema(): JsonSchema {
        return Schema.string('The workflow: its id or its name (as list_workflows shows).', null, 120);
    },

    runSchema(): JsonSchema {
        return Schema.integer('The run’s id (as list_workflow_runs or run_workflow return).', 1);
    },
};
