/**
 * App\Models\AgentTask (app/Models/AgentTask.php), table `agent_tasks`.
 *
 * A coding task handed to one or more agents on one of the workspace's
 * machines. Each agent is a run of the task's own one-step workflow, so the
 * workflow engine clones, runs the agent and opens the pull request.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';
import type { BelongsTo, HasMany } from '@/server/orm/relations';
import { AgentQueued } from './AgentQueued';
import { Machine } from './Machine';
import { User } from './User';
import { Workflow } from './Workflow';
import { WorkflowRun } from './WorkflowRun';
import { Workspace } from './Workspace';

export interface AgentTaskAttributes {
    id: number;
    workspace_id: number;
    user_id: number | null;
    workflow_id: number;
    machine_id: number;
    service: string;
    title: string;
    prompt: string;
    agent: string;
    model: string | null;
    repo: string | null;
    branch: string;
    pull_request: boolean;
    agents: number;
    created_at: Carbon | null;
    updated_at: Carbon | null;
    context: { ref: string; kind: string; label: string; text: string } | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface AgentTask extends AgentTaskAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class AgentTask extends Model {
    static override table = 'agent_tasks';
    static override phpClass = 'App\\Models\\AgentTask';
    static override guarded = ['id', 'workspace_id'];
    static override casts = {
        pull_request: 'boolean',
        agents: 'integer',
        context: 'array',
    } as const;

    /** At once, per message: more than a machine fits wait in line for room. */
    static readonly MAX_AGENTS = 20;

    workspace(): BelongsTo<Workspace> {
        return this.belongsTo(Workspace, 'workspace_id', 'id');
    }

    user(): BelongsTo<User> {
        return this.belongsTo(User, 'user_id', 'id');
    }

    workflow(): BelongsTo<Workflow> {
        return this.belongsTo(Workflow, 'workflow_id', 'id');
    }

    machine(): BelongsTo<Machine> {
        return this.belongsTo(Machine, 'machine_id', 'id');
    }

    queued(): HasMany<AgentQueued> {
        return this.hasMany(AgentQueued, 'agent_task_id', 'id').orderBy('id');
    }

    runs(): HasMany<WorkflowRun> {
        return this.hasMany(WorkflowRun, 'workflow_id', 'workflow_id');
    }
}
