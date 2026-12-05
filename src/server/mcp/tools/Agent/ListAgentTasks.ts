/** App\Mcp\Tools\Agent\ListAgentTasks (list_agent_tasks). */
import { AgentTask } from '@/server/models/AgentTask';
import { AgentTasks } from '@/server/support/Agents/AgentTasks';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { Tool } from '../../Tool';
import { Agents } from './Agents';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export class ListAgentTasks extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Agent\\ListAgentTasks';

    override enabled(): boolean {
        return Agents.enabled();
    }

    name(): string {
        return 'list_agent_tasks';
    }

    title(): string {
        return 'List agent tasks';
    }

    description(): string {
        return 'Lists agent tasks, newest activity first, like the Agents page’s task list. Each has its status (running, queued, review: a pull request is open, merged, done, failed or stopped), its repository and branch, the machine, how many agents are waiting for room, and each agent’s state, what it’s doing now and its pull request. get_agent_task has one task in full.';
    }

    override inputSchema(): JsonSchema {
        return Schema.object({
            status: Schema.string('Only tasks in this state.', ['running', 'queued', 'review', 'merged', 'done', 'failed', 'stopped']),
            limit: Schema.integer('How many (default 20, up to 100).', 1, 100),
        });
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(args, {
            status: ['sometimes', 'string', 'in:running,queued,review,merged,done,failed,stopped'],
            limit: ['sometimes', 'integer', 'min:1', 'max:100'],
        });
        const limit = Math.trunc(Number(data.limit ?? 20));
        const filtering = data.status !== undefined && data.status !== null;
        // A task's status is worked out from its runs, so a status filter pages through them all.
        const batch = filtering ? 200 : limit;
        let rows: Row[] = [];
        for (let offset = 0; rows.length < limit; offset += batch) {
            const list = (await AgentTask.query()
                .where('workspace_id', context.workspace.id)
                .with('machine', 'user')
                .latest('updated_at')
                .orderByDesc('id')
                .offset(offset)
                .limit(batch)
                .get()) as AgentTask[];
            const found = (await AgentTasks.make().rows(list)) as Row[];
            rows.push(...(filtering ? found.filter((r) => r.status === data.status) : found));
            if (!filtering || list.length < batch) break;
        }
        rows = rows.slice(0, limit);

        return {
            tasks: rows.map((row) => ({
                id: row.id,
                title: row.title,
                status: row.status,
                agent: row.agentName,
                model: row.model,
                repo: row.repo,
                branch: row.branch,
                machine: row.machine,
                startedBy: row.user,
                waiting: row.waiting,
                agents: (row.agents as Row[]).map((a) => ({
                    run: a.run,
                    state: a.state,
                    doing: a.phase,
                    message: a.message,
                    pr: a.pr,
                    prState: a.prState,
                    seconds: a.seconds,
                })),
                updatedAt: row.updatedAt,
                url: context.url(`/agents/${row.id}`),
            })),
        };
    }
}
