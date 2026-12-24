/** Ported pages under resources/js/pages/workspace (one line each). */
import type { PageLoaders } from './types';

export const workspacePages: PageLoaders = {
    'workspace/Machines': () => import('../workspace/Machines'),
    'workspace/Fixes': () => import('../workspace/Fixes'),
    'workspace/Help': () => import('../workspace/Help'),
    'workspace/SetupGuide': () => import('../workspace/SetupGuide'),
    'workspace/SlackLink': () => import('../workspace/SlackLink'),
    'workspace/Integrations': () => import('../workspace/Integrations'),
    'workspace/IntegrationShow': () => import('../workspace/IntegrationShow'),
    'workspace/Services': () => import('../workspace/Services'),
    'workspace/ServiceShow': () => import('../workspace/ServiceShow'),
    'workspace/Deployments': () => import('../workspace/Deployments'),
    'workspace/ExternalServiceShow': () => import('../workspace/ExternalServiceShow'),
    'workspace/Projects': () => import('../workspace/Projects'),
    'workspace/ProjectShow': () => import('../workspace/ProjectShow'),
    'workspace/code/WorkspaceCode': () => import('../workspace/code/WorkspaceCode'),
    'workspace/code/SetUpCode': () => import('../workspace/code/SetUpCode'),
    'workspace/code/ReviewChanges': () => import('../workspace/code/ReviewChanges'),
    'workspace/Agents': () => import('../workspace/Agents'),
    'workspace/AgentTaskShow': () => import('../workspace/AgentTaskShow'),
    'workspace/Workflows': () => import('../workspace/Workflows'),
    'workspace/WorkflowEditor': () => import('../workspace/WorkflowEditor'),
};
