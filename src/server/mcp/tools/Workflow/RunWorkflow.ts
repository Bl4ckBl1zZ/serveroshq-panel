/** App\Mcp\Tools\Workflow\RunWorkflow (run_workflow). */
import { app } from '@/server/laravel/container';
import { Workflow } from '@/server/models/Workflow';
import { AgentAccess } from '@/server/support/Workflows/AgentAccess';
import { AgentRuns } from '@/server/support/Workflows/AgentRuns';
import { WorkflowEngine } from '@/server/support/Workflows/WorkflowEngine';
import { WorkflowInputs } from '@/server/support/Workflows/WorkflowInputs';
import { WorkflowSteps } from '@/server/support/Workflows/WorkflowSteps';
import { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool } from '../../Tool';
import { ToolError } from '../../ToolError';
import { WorkflowView } from './WorkflowView';
import { Workflows } from './Workflows';

/** usleep(), through the container's 'sleep' binding when a test fakes it. */
async function usleep(microseconds: number): Promise<void> {
    if (app.bound('sleep')) {
        await app.make<{ usleep(us: number): unknown }>('sleep').usleep(microseconds);
        return;
    }
    await new Promise((resolve) => setTimeout(resolve, microseconds / 1000));
}

export class RunWorkflow extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Workflow\\RunWorkflow';

    name(): string {
        return 'run_workflow';
    }

    title(): string {
        return 'Run a workflow now';
    }

    description(): string {
        return (
            'Runs a workflow now, by hand, like the Run button in its editor: whether or not it’s on, so it can be tried before it is. Its steps really happen (restarts, deploys, backups, commands, alerts, HTTP calls), so say what it will do and check with the person first. ' +
            'An event trigger pretends the event happened to what its filters name (or the first machine and service), with data.test true; a webhook trigger gets ref “refs/heads/main”. It must have no problems (get_workflow), the plan must include workflows, and a workflow runs at most ' +
            Workflow.RUNS_PER_HOUR +
            ' times an hour. A workflow with a command step needs a connection allowed to run commands, and without one its redeploy and promote steps fail for an app that can control Docker on its machine (its repository’s own Compose file, or the Docker socket). ' +
            'Agents only run workflows a person allowed for them (agentAccess in get_workflow): off refuses; ask queues the run for a person to approve in ServerOS (state approval, waitingForApproval true; nothing runs until they do, and the request expires after ' +
            AgentRuns.APPROVAL_HOURS +
            ' hours); auto runs it now. Give reason: the person approving reads it. ' +
            'Returns the run (id, state, each step’s state and message, the log). Steps that wait for a machine, a wait or a monitor check keep the run going after this answers: pass wait (seconds, up to 25) to wait for it to finish first, and follow it with get_workflow_run (and the jobs it lists with get_job).'
        );
    }

    override inputSchema(): JsonSchema {
        return Schema.object(
            {
                workflow: Workflows.workflowSchema(),
                wait: Schema.integer('Seconds to wait for the run to finish before answering (0–25, default 0). Runs that take longer keep going.', 0, McpContext.MAX_WAIT_SECONDS),
                reason: Schema.string('Why you want to run it, in a sentence or two. The person who approves it sees this, and it stays in the activity log.', null, 500),
            },
            ['workflow'],
        );
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    override openWorld(): boolean {
        return true;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(args, {
            workflow: ['required', Workflows.reference()],
            wait: ['sometimes', 'integer', 'min:0', 'max:' + McpContext.MAX_WAIT_SECONDS],
            reason: ['sometimes', 'nullable', 'string', 'max:500'],
        });

        const workspace = context.workspace;
        const workflow = await Workflows.find(context, data.workflow);
        if (!workspace.hasAutomations()) {
            throw new ToolError('Workflows aren’t included in this workspace’s plan.');
        }
        const graph = WorkflowSteps.clean(workflow.graph);
        const problems = await WorkflowSteps.problems(graph, workspace);
        if (Object.keys(problems).length > 0) {
            throw new ToolError('Fix the steps marked with a warning first. ' + Workflows.problemText(Workflows.problems(problems, graph)));
        }
        Workflows.requireCommands(context, graph, 'running');

        const access = AgentAccess.of(workflow);
        if (access === AgentAccess.OFF) {
            throw new ToolError(
                `Agents can’t run “${workflow.name}”: its agent access is off. Only a person can change that, in the workflow’s editor (Agent access): “Ask first” lets agents ask to run it, “Run on their own” lets them run it.`,
            );
        }
        const agent = await AgentRuns.fromMcp(context, typeof data.reason === 'string' ? data.reason : null, access === AgentAccess.ASK);

        const engine = WorkflowEngine.make();
        const sample = await WorkflowInputs.sampleData(workflow);
        const run = await context.within(() => engine.start(workflow, 'manual', `Run by ${context.user.name}`, sample, context.user, true, false, agent));
        if (run === null) {
            throw new ToolError('It has run ' + Workflow.RUNS_PER_HOUR + ' times in the last hour; try again later.');
        }
        if (run.state === AgentRuns.STATE) {
            await run.load('user');

            return {
                run: await WorkflowView.run(run, context),
                waitingForApproval: true,
                expiresAt: AgentRuns.expiresAt(run)?.toIso8601String() ?? null,
                note: `Run #${run.id} is waiting for a person to approve it in ServerOS: nothing has run yet. Tell the person; it expires if nobody approves it within ${AgentRuns.APPROVAL_HOURS} hours. Follow it with get_workflow_run.`,
            };
        }

        const deadline = Date.now() + Math.trunc(Number(data.wait ?? 0)) * 1000;
        while (!run.finished() && Date.now() < deadline) {
            await usleep(500_000);
            await run.refresh();
        }
        await run.load('user');

        return {
            run: await WorkflowView.run(run, context),
            note: run.finished() ? `Run #${run.id} ${run.state}.` : `Run #${run.id} is still going: follow it with get_workflow_run.`,
        };
    }
}
