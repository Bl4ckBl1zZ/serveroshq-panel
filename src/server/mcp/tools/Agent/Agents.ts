/** App\Mcp\Tools\Agent\Agents: what the agent tools share: finding a task or one of its agents, and the checks before agents run. */
import { WorkspacePermission } from '@/server/enums/WorkspacePermission';
import { config } from '@/server/laravel/config';
import { AgentTask } from '@/server/models/AgentTask';
import type { WorkflowRun } from '@/server/models/WorkflowRun';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { ToolError } from '../../ToolError';

/** PHP (int) of a validated integer argument. */
const int = (value: unknown): number => Math.trunc(Number(value));

export const Agents = {
    phpClass: 'App\\Mcp\\Tools\\Agent\\Agents',

    /** The tools are there while the Agents page is. */
    enabled(): boolean {
        return Boolean(config('serveros.agents'));
    },

    taskSchema(): JsonSchema {
        return Schema.integer('The task’s id, as start_agents or list_agent_tasks gave it.', 1);
    },

    agentSchema(): JsonSchema {
        return Schema.integer('One agent of the task: its run id, from get_agent_task’s agents.', 1);
    },

    async task(context: McpContext, id: unknown): Promise<AgentTask> {
        const task = (await AgentTask.query().where('workspace_id', context.workspace.id).find(int(id))) as AgentTask | null;
        if (task === null) {
            throw new ToolError(`No agent task #${String(id)} in ${context.workspace.name}. list_agent_tasks shows them.`);
        }

        return task;
    },

    async agent(task: AgentTask, run: unknown): Promise<WorkflowRun> {
        const found = (await task.runs().find(int(run))) as WorkflowRun | null;
        if (found === null) {
            throw new ToolError(`Agent ${String(run)} isn’t part of task #${task.id}. get_agent_task lists its agents.`);
        }

        return found;
    },

    /** The same checks as the Agents page before anything runs on a machine. */
    async requireCanRun(context: McpContext, hosted = false): Promise<void> {
        await context.require(WorkspacePermission.ManageMachines);
        // ServerOS's machines are paid for in agent time: no plan or two-factor needed there.
        if (hosted) {
            return;
        }
        if (!context.workspace.hasAutomations()) {
            throw new ToolError('Agents come with Pro. The person can choose Pro or Scale in ServerOS under Settings → Billing.');
        }
        if (!context.user.hasEnabledTwoFactorAuthentication()) {
            throw new ToolError('Turn on two-factor authentication to run agents: the person can do that in ServerOS under Settings → Security.');
        }
    },

    url(context: McpContext, task: AgentTask): string {
        return context.url(`/agents/${task.id}`);
    },
};
