/** App\Mcp\Tools\Agent\StopAgentTask (stop_agent_task). */
import type { Machine } from '@/server/models/Machine';
import { AgentTasks } from '@/server/support/Agents/AgentTasks';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool } from '../../Tool';
import { ToolError } from '../../ToolError';
import { Agents } from './Agents';

export class StopAgentTask extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Agent\\StopAgentTask';

    override enabled(): boolean {
        return Agents.enabled();
    }

    name(): string {
        return 'stop_agent_task';
    }

    title(): string {
        return 'Stop an agent task';
    }

    description(): string {
        return (
            'Stops every agent on a task, like Stop on its page: agents waiting in line never start, and working ones are ended on the machine with everything they started. Their unfinished work is lost; pull requests already open stay open. add_agents can start more later. ' +
            'Ask the person first unless they asked you to stop it, then pass confirm set to the task’s title exactly.'
        );
    }

    override inputSchema(): JsonSchema {
        return Schema.object(
            {
                task: Agents.taskSchema(),
                confirm: Schema.confirm('the task’s title'),
            },
            ['task', 'confirm'],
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
            task: ['required', 'integer', 'min:1'],
            confirm: ['nullable', 'string', 'max:200'],
        });
        const task = await Agents.task(context, data.task);
        if (!(await task.queued().exists()) && !(await task.runs().where('state', 'running').exists())) {
            AuditContext.nothingChanged();

            return { task: { id: task.id, title: task.title }, stopped: 0, note: 'Nothing on it is working or waiting.' };
        }
        const given = String(data.confirm ?? '').trim();
        if (given === '') {
            throw new ToolError(
                `Check with the person first: this ends its agents and their unfinished work. Then call again with confirm set to the task’s title exactly: “${task.title}”.`,
            );
        }
        if (given !== task.title) {
            throw new ToolError(`confirm doesn’t match. It must be the task’s title exactly: “${task.title}”. Nothing was stopped.`);
        }

        const stopped = await context.within(() => AgentTasks.make().stop(task, context.user));
        await context.record('agent.stop', task.title, (await task.related<Machine>('machine')) ?? null, { stopped });

        return {
            task: { id: task.id, title: task.title, url: Agents.url(context, task) },
            stopped,
            note: `Stopped ${stopped} agent` + (stopped === 1 ? '' : 's') + '.',
        };
    }
}
