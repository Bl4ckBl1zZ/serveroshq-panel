/** App\Mcp\Tools\AgentTools: coding agents on the workspace's machines, like the Agents page. Each says it's off while Agents is (Agents.enabled). */
import type { ToolGroup } from '../ToolGroup';
import { AddAgents } from './Agent/AddAgents';
import { GetAgentTask } from './Agent/GetAgentTask';
import { ListAgentMachines } from './Agent/ListAgentMachines';
import { ListAgentTasks } from './Agent/ListAgentTasks';
import { MergeAgentPullRequest } from './Agent/MergeAgentPullRequest';
import { StartAgents } from './Agent/StartAgents';
import { StopAgentTask } from './Agent/StopAgentTask';

export const AgentTools: ToolGroup = {
    phpClass: 'App\\Mcp\\Tools\\AgentTools',
    tools: () => [ListAgentMachines, ListAgentTasks, GetAgentTask, StartAgents, AddAgents, StopAgentTask, MergeAgentPullRequest],
};
