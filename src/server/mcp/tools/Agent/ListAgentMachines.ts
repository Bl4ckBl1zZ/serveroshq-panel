/** App\Mcp\Tools\Agent\ListAgentMachines (list_agent_machines). */
import { AgentTasks } from '@/server/support/Agents/AgentTasks';
import { agentHosting } from '@/server/support/Extensions/AgentHosting';
import { AgentSpec } from '@/server/support/Workflows/AgentSpec';
import type { McpContext } from '../../McpContext';
import { Tool } from '../../Tool';
import { Agents } from './Agents';

export class ListAgentMachines extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Agent\\ListAgentMachines';

    override enabled(): boolean {
        return Agents.enabled();
    }

    name(): string {
        return 'list_agent_machines';
    }

    title(): string {
        return 'Machines that can run agents';
    }

    description(): string {
        return (
            'Lists the workspace’s machines with the containers agents can run in, like the machine picker on the Agents page. ' +
            'Each machine says whether it’s online, how many agents fit on it at once (slots, from its memory: about ' +
            AgentTasks.GB_PER_AGENT +
            ' GB each, at most ' +
            AgentTasks.MAX_SLOTS +
            ') and how many are working there now. ' +
            'Containers marked agent are a Coding agent container (or named like one): start_agents picks the first of those when you don’t name one. A machine with none needs a Coding agent container first: the person can add one from the Agents page. ' +
            'Also lists the agents you can choose: ' +
            Object.entries(AgentSpec.AGENTS)
                .map(([k, v]) => `${k} (${v})`)
                .join(', ') +
            '.'
        );
    }

    async handle(context: McpContext): Promise<Record<string, unknown>> {
        const machines = await AgentTasks.machines(context.workspace);

        return {
            machines: machines.map((m) => ({
                ...m,
                free: Math.max(0, m.slots - m.running),
                url: context.url(`/machines/${m.id}`),
            })),
            agents: AgentSpec.AGENTS,
            // ServerOS's own machines, when offered: start_agents with on_serveros.
            serverOS: await agentHosting().offer(context.workspace, context.user),
            planAllows: context.workspace.hasAutomations(),
            note: machines.some((m) => m.containers.some((c) => c.agent === true))
                ? null
                : 'No machine has a Coding agent container yet. The person can add one from the Agents page (' + context.url('/agents') + ').',
        };
    }
}
