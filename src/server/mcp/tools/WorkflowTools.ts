/** App\Mcp\Tools\WorkflowTools: workflows, their templates and runs. */
import type { ToolGroup } from '../ToolGroup';
import { CancelWorkflowRun } from './Workflow/CancelWorkflowRun';
import { CreateWorkflow } from './Workflow/CreateWorkflow';
import { DeleteWorkflow } from './Workflow/DeleteWorkflow';
import { GetWorkflow } from './Workflow/GetWorkflow';
import { GetWorkflowReference } from './Workflow/GetWorkflowReference';
import { GetWorkflowRun } from './Workflow/GetWorkflowRun';
import { ListWorkflowRuns } from './Workflow/ListWorkflowRuns';
import { ListWorkflows } from './Workflow/ListWorkflows';
import { ListWorkflowTemplates } from './Workflow/ListWorkflowTemplates';
import { RunWorkflow } from './Workflow/RunWorkflow';
import { UpdateWorkflow } from './Workflow/UpdateWorkflow';

export const WorkflowTools: ToolGroup = {
    phpClass: 'App\\Mcp\\Tools\\WorkflowTools',
    tools: () => [
        ListWorkflows,
        GetWorkflow,
        GetWorkflowReference,
        ListWorkflowTemplates,
        CreateWorkflow,
        UpdateWorkflow,
        RunWorkflow,
        ListWorkflowRuns,
        GetWorkflowRun,
        CancelWorkflowRun,
        DeleteWorkflow,
    ],
};
