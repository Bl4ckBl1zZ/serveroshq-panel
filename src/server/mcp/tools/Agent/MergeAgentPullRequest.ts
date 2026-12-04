/** App\Mcp\Tools\Agent\MergeAgentPullRequest (merge_agent_pull_request). */
import { AgentTasks } from '@/server/support/Agents/AgentTasks';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool } from '../../Tool';
import { ToolError } from '../../ToolError';
import { Agents } from './Agents';

export class MergeAgentPullRequest extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Agent\\MergeAgentPullRequest';

    override enabled(): boolean {
        return Agents.enabled();
    }

    name(): string {
        return 'merge_agent_pull_request';
    }

    title(): string {
        return 'Merge an agent’s pull request';
    }

    description(): string {
        return (
            'Squash-merges one agent’s pull request on GitHub, like Merge on the task’s page. The other agents’ pull requests from the same message are closed and their waiting agents dropped, since one answer was picked. ' +
            'Only a pull request ServerOS opened for that agent, in the task’s repository, can be merged. Needs two-factor authentication. ' +
            'Read its changes first (get_agent_task), ask the person, then pass confirm set to the pull request’s link exactly.'
        );
    }

    override inputSchema(): JsonSchema {
        return Schema.object(
            {
                task: Agents.taskSchema(),
                agent: Agents.agentSchema(),
                confirm: Schema.confirm('the pull request’s link'),
            },
            ['task', 'agent', 'confirm'],
        );
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    override destructive(): boolean {
        return true;
    }

    override openWorld(): boolean {
        return true;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(args, {
            task: ['required', 'integer', 'min:1'],
            agent: ['required', 'integer', 'min:1'],
            confirm: ['nullable', 'string', 'max:200'],
        });
        const task = await Agents.task(context, data.task);
        const run = await Agents.agent(task, data.agent);
        if (!context.user.hasEnabledTwoFactorAuthentication()) {
            throw new ToolError('Turn on two-factor authentication to merge: the person can do that in ServerOS under Settings → Security.');
        }
        const pr = AgentTasks.prFor(task, run);
        if (pr === null) throw new ToolError(`Agent ${run.id} has no pull request to merge.`);
        const given = String(data.confirm ?? '').trim();
        if (given !== pr) {
            throw new ToolError(
                (given === '' ? 'Check with the person first: this merges into ' : 'confirm doesn’t match. ') +
                    `${task.repo ?? ''} and closes the other agents’ pull requests from the same message. Call again with confirm set to the pull request’s link exactly: ${pr}`,
            );
        }

        let sha: string;
        try {
            sha = await context.within(() => AgentTasks.make().merge(task, run, context.user));
        } catch (e) {
            if (e instanceof RuntimeException) throw new ToolError(e.message);
            throw e;
        }
        await context.record('agent.merge', task.title, null, { commit: sha.substring(0, 7) });

        return {
            task: { id: task.id, title: task.title, url: Agents.url(context, task) },
            pr,
            commit: sha,
            note: `Merged ${pr} as ` + sha.substring(0, 7) + '.',
        };
    }
}
