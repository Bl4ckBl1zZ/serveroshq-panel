/**
 * App\Models\AgentQueued (app/Models/AgentQueued.php), table `agent_task_queue`.
 *
 * An agent waiting to start: its machine is full, or it was asked to run
 * tonight while the machine is quiet.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';
import type { BelongsTo } from '@/server/orm/relations';
import { AgentTask } from './AgentTask';
import { User } from './User';

export interface AgentQueuedAttributes {
    id: number;
    agent_task_id: number;
    user_id: number | null;
    turn: string;
    notes: string | null;
    after_run_id: number | null;
    not_before: Carbon | null;
    quiet: boolean;
    created_at: Carbon | null;
    updated_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface AgentQueued extends AgentQueuedAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class AgentQueued extends Model {
    static override table = 'agent_task_queue';
    static override phpClass = 'App\\Models\\AgentQueued';
    static override guarded = ['id'];
    static override casts = {
        not_before: 'datetime',
        quiet: 'boolean',
    } as const;

    task(): BelongsTo<AgentTask> {
        return this.belongsTo(AgentTask, 'agent_task_id', 'id');
    }

    user(): BelongsTo<User> {
        return this.belongsTo(User, 'user_id', 'id');
    }
}
