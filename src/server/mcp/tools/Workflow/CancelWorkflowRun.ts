/** App\Mcp\Tools\Workflow\CancelWorkflowRun (cancel_workflow_run). */
import type { Workflow } from '@/server/models/Workflow';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { WorkflowEngine } from '@/server/support/Workflows/WorkflowEngine';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool } from '../../Tool';
import { WorkflowView } from './WorkflowView';
import { Workflows } from './Workflows';

export class CancelWorkflowRun extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Workflow\\CancelWorkflowRun';

    name(): string {
        return 'cancel_workflow_run';
    }

    title(): string {
        return 'Cancel a workflow run';
    }

    description(): string {
        return (
            'Cancels a run that’s still going, like the Cancel button on a run: steps not done yet (running, waiting or pending) are marked cancelled and nothing more of the run happens. It can’t be resumed (run_workflow starts a new one), and work already sent to a machine (a deploy, a restart, a command, a backup) carries on there: follow those jobs with get_job. ' +
            'Ask the person first unless they asked you to stop it, then pass confirm set to the workflow’s name exactly. A run that already finished is left as it is.'
        );
    }

    override inputSchema(): JsonSchema {
        return Schema.object(
            {
                run: Workflows.runSchema(),
                workflow: Schema.string('Optional: the workflow it should belong to (id or name), as a check.', null, 120),
                confirm: Schema.confirm('the workflow’s name'),
            },
            ['run', 'confirm'],
        );
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    override destructive(): boolean {
        return true;
    }

    override idempotent(): boolean {
        return true;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(args, {
            run: ['required', 'integer', 'min:1'],
            workflow: ['sometimes', Workflows.reference()],
            confirm: ['nullable', 'string', 'max:200'],
        });

        let workflow = data.workflow !== undefined && data.workflow !== null ? await Workflows.find(context, data.workflow) : null;
        const run = await Workflows.run(context, data.run, workflow);
        workflow ??= await run.related<Workflow>('workflow');
        if (run.finished()) {
            AuditContext.nothingChanged();
            await run.load('user');

            return {
                run: await WorkflowView.run(run, context),
                note: `Run #${run.id} already ${run.state}; nothing to cancel.`,
            };
        }
        Workflows.confirm(data, workflow, 'stops the run');

        const engine = WorkflowEngine.make();
        await context.within(() => engine.cancel(run, context.user));
        await run.refresh();
        await run.load('user');
        const jobs = Object.values(run.steps ?? {}).flatMap((s) => (s.jobs !== null && typeof s.jobs === 'object' ? Object.values(s.jobs as Record<string, unknown>) : []));

        return {
            run: await WorkflowView.run(run, context),
            note: `Cancelled run #${run.id} of “${workflow.name}”.` + (jobs.length === 0 ? '' : ' Machine work it had started carries on there; get_job follows it: ' + jobs.join(', ') + '.'),
        };
    }
}
