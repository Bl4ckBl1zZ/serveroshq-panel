/** App\Mcp\Tools\Agent\GetAgentTask (get_agent_task). */
import { WorkspacePermission } from '@/server/enums/WorkspacePermission';
import { AgentTasks } from '@/server/support/Agents/AgentTasks';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { Tool } from '../../Tool';
import { Agents } from './Agents';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const isEmpty = (v: unknown) => v === null || v === undefined || (Array.isArray(v) && v.length === 0);

export class GetAgentTask extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Agent\\GetAgentTask';

    override enabled(): boolean {
        return Agents.enabled();
    }

    name(): string {
        return 'get_agent_task';
    }

    title(): string {
        return 'Get an agent task';
    }

    description(): string {
        return (
            'One agent task in full, like its page: what it was asked, where it runs, and each agent with its state, what it’s doing now, its plan, its last steps (files read and edited, commands run), its answer when it’s done, its pull request and what it cost. Agents still waiting for room or for tonight are listed under waiting. ' +
            'Pass agent (a run id) for that one agent’s whole step list and the last lines of its output. Agents can take many minutes: check back rather than waiting here. ' +
            'What agents read and printed on the machine is only shown to people who can manage machines.'
        );
    }

    override inputSchema(): JsonSchema {
        return Schema.object(
            {
                task: Agents.taskSchema(),
                agent: Agents.agentSchema(),
            },
            ['task'],
        );
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(args, {
            task: ['required', 'integer', 'min:1'],
            agent: ['sometimes', 'integer', 'min:1'],
        });
        const task = await Agents.task(context, data.task);
        const one = data.agent !== undefined && data.agent !== null ? (await Agents.agent(task, data.agent)).id : null;
        await task.load('machine', 'user');
        const detail = (await AgentTasks.make().detail(task, true, await context.can(WorkspacePermission.ManageMachines))) as Row;

        const chosen = one === null ? (detail.agents as Row[]) : (detail.agents as Row[]).filter((a) => a.run === one);
        const agents = chosen.map((a) => {
            const mine = one === a.run;
            const steps = (a.steps as Row[]) ?? [];
            const entry: Row = {
                run: a.run,
                state: a.state,
                doing: a.phase,
                message: a.message,
                model: a.model,
                startedAt: a.startedAt,
                seconds: a.seconds,
                followsOn: a.after,
                notes: a.notes,
                plan: a.plan,
                steps: (mine ? steps : steps.slice(-8)).map((s) => `${s.k}: ${s.t}${s.d !== null && s.d !== undefined ? ` (${s.d})` : ''}`.trim()),
                summary: a.summary !== '' ? a.summary : null,
                error: a.error,
                stat: a.stat,
                cost: a.cost,
                pr: a.pr,
                prState: a.prState,
                prBranch: a.prBranch,
                merged: a.merged,
                preview: (a.preview as Row | null)?.url ?? null,
                output: mine ? (a.log as string[]).slice(-150) : null,
                machineJob: a.machineJob,
            };

            return Object.fromEntries(Object.entries(entry).filter(([, v]) => !isEmpty(v)));
        });

        return {
            task: {
                id: detail.id,
                title: detail.title,
                status: detail.status,
                prompt: detail.prompt,
                startedFrom: detail.context,
                agent: detail.agentName,
                model: detail.model,
                repo: detail.repo,
                branch: detail.branch,
                pullRequests: detail.pullRequest,
                machine: detail.machine,
                container: detail.service,
                startedBy: detail.user,
                capacity: detail.capacity,
                url: Agents.url(context, task),
            },
            agents,
            waiting: detail.waiting,
        };
    }
}
