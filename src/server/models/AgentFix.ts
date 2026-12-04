/**
 * App\Models\AgentFix (app/Models/AgentFix.php), table `agent_fixes`.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';
import type { BelongsTo, HasMany } from '@/server/orm/relations';
import { DaemonJob } from './DaemonJob';
import { Machine } from './Machine';
import { User } from './User';
import { Workspace } from './Workspace';

export interface AgentFixAttributes {
    id: number;
    workspace_id: number;
    machine_id: number;
    service_key: string | null;
    service_name: string | null;
    user_id: number | null;
    source: string;
    note: string | null;
    state: string;
    title: string | null;
    cause: string | null;
    explanation: string | null;
    confidence: string | null;
    evidence: Record<string, unknown> | null;
    actions: Record<string, unknown>[] | null;
    results: Record<string, unknown>[] | null;
    model: string | null;
    error: string | null;
    decided_by: number | null;
    decided_at: Carbon | null;
    finished_at: Carbon | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface AgentFix extends AgentFixAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class AgentFix extends Model {
    static override table = 'agent_fixes';
    static override phpClass = 'App\\Models\\AgentFix';
    static override guarded = ['id'];
    static override casts = {
        evidence: 'array',
        actions: 'array',
        results: 'array',
        decided_at: 'datetime',
        finished_at: 'datetime',
    } as const;

    static readonly ACTIVE = ['investigating', 'running'] as const;
    static readonly FINISHED = ['nothing_to_do', 'fixed', 'failed', 'declined', 'error'] as const;

    workspace(): BelongsTo<Workspace> {
        return this.belongsTo(Workspace, 'workspace_id', 'id');
    }

    machine(): BelongsTo<Machine> {
        return this.belongsTo(Machine, 'machine_id', 'id');
    }

    user(): BelongsTo<User> {
        return this.belongsTo(User, 'user_id', 'id');
    }

    decider(): BelongsTo<User> {
        return this.belongsTo(User, 'decided_by', 'id');
    }

    jobs(): HasMany<DaemonJob> {
        return this.hasMany(DaemonJob, 'agent_fix_id', 'id');
    }
}
