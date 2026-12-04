/** App\Mcp\Tools\Agent\AddAgents (add_agents). */
import { blank } from '@/server/laravel/validation/support';
import { AgentTask } from '@/server/models/AgentTask';
import type { Machine } from '@/server/models/Machine';
import type { WorkflowRun } from '@/server/models/WorkflowRun';
import { AgentTasks } from '@/server/support/Agents/AgentTasks';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool } from '../../Tool';
import { ToolError } from '../../ToolError';
import { Agents } from './Agents';

export class AddAgents extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Agent\\AddAgents';

    override enabled(): boolean {
        return Agents.enabled();
    }

    name(): string {
        return 'add_agents';
    }

    title(): string {
        return 'Add agents or a follow-up to a task';
    }

    description(): string {
        return (
            'Asks for more agents on an agent task, like the follow-up box on its page. With just agents, more of them try the task from the start. ' +
            'With notes and after (one agent’s run id), they follow on from that agent: they’re told what it did and what to change, and while its pull request is open they build on its branch. ' +
            'Like start_agents, more than the machine fits wait in line; it needs a connection allowed to run commands, two-factor authentication and Pro. Check with the person first.'
        );
    }

    override inputSchema(): JsonSchema {
        return Schema.object(
            {
                task: Agents.taskSchema(),
                agents: Schema.integer('How many (1–' + AgentTask.MAX_AGENTS + ', default 1).', 1, AgentTask.MAX_AGENTS),
                notes: Schema.string('What to change or try, for a follow-up. Needed with after.', null, 4000),
                after: Agents.agentSchema(),
                when: Schema.string('now (default), or tonight.', ['now', 'tonight']),
            },
            ['task'],
        );
    }

    override scope(): string {
        return Scopes.COMMANDS;
    }

    override idempotent(): boolean {
        return false;
    }

    override openWorld(): boolean {
        return true;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(args, {
            task: ['required', 'integer', 'min:1'],
            agents: ['sometimes', 'integer', 'min:1', 'max:' + AgentTask.MAX_AGENTS],
            notes: ['sometimes', 'nullable', 'string', 'max:4000'],
            after: ['sometimes', 'integer', 'min:1'],
            when: ['sometimes', 'string', 'in:now,tonight'],
        });
        const task = await Agents.task(context, data.task);
        const machine = (await task.related<Machine>('machine'))!;
        await Agents.requireCanRun(context, machine.hosted_by !== null);
        const after = data.after !== undefined && data.after !== null ? await Agents.agent(task, data.after) : null;
        if (after !== null && blank(data.notes ?? null)) {
            throw new ToolError('Say what to change, in notes.');
        }

        let asked: { started: WorkflowRun[]; queued: number };
        try {
            asked = await context.within(() =>
                AgentTasks.make().request(
                    task,
                    context.user,
                    Math.trunc(Number(data.agents ?? 1)),
                    (data.notes as string | null | undefined) ?? null,
                    after,
                    String(data.when ?? 'now'),
                ),
            );
        } catch (e) {
            if (e instanceof RuntimeException) throw new ToolError(e.message);
            throw e;
        }
        await context.record(after !== null ? 'agent.follow_up' : 'agent.more', task.title, machine, {
            started: asked.started.length,
            waiting: asked.queued,
        });
        const started = asked.started.length;

        return {
            task: { id: task.id, title: task.title, url: Agents.url(context, task) },
            started: asked.started.map((run) => run.id),
            waiting: asked.queued,
            note: `${started} started` + (asked.queued > 0 ? `, ${asked.queued} waiting` : '') + '. Follow them with get_agent_task.',
        };
    }
}
