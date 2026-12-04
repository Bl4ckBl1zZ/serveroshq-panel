/**
 * App\Models\MaintenanceWindow (app/Models/MaintenanceWindow.php), table `maintenance_windows`.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';
import { now } from '@/server/laravel/clock';
import type { Builder } from '@/server/orm/Builder';
import type { BelongsTo } from '@/server/orm/relations';
import { Machine } from './Machine';
import { User } from './User';
import { Workspace } from './Workspace';

export interface MaintenanceWindowAttributes {
    id: number;
    workspace_id: number;
    machine_id: number;
    created_by: number | null;
    starts_at: Carbon;
    ends_at: Carbon;
    reason: string | null;
    public: boolean;
    action: string;
    state: string;
    phase: string | null;
    job_id: string | null;
    started_at: Carbon | null;
    finished_at: Carbon | null;
    outcome: string | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface MaintenanceWindow extends MaintenanceWindowAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class MaintenanceWindow extends Model {
    static override table = 'maintenance_windows';
    static override phpClass = 'App\\Models\\MaintenanceWindow';
    static override guarded = ['id'];
    static override casts = {
        starts_at: 'datetime',
        ends_at: 'datetime',
        started_at: 'datetime',
        finished_at: 'datetime',
        public: 'boolean',
    } as const;

    static override attributeDefaults = { state: 'scheduled', action: 'none', public: true };

    static override scopes = {
        upcoming: (q: Builder<MaintenanceWindow>, days: number = MaintenanceWindow.SHOWN_DAYS_AHEAD) =>
            q.where('state', 'scheduled').where('starts_at', '<=', now().addDays(days)).orderBy('starts_at'),
    };

    static readonly ACTIONS = ['none', 'reboot', 'updates'] as const;
    static readonly MAX_DAYS_AHEAD = 60;
    static readonly SHOWN_DAYS_AHEAD = 14;

    machine(): BelongsTo<Machine> {
        return this.belongsTo(Machine, 'machine_id', 'id');
    }

    workspace(): BelongsTo<Workspace> {
        return this.belongsTo(Workspace, 'workspace_id', 'id');
    }

    creator(): BelongsTo<User> {
        return this.belongsTo(User, 'created_by', 'id');
    }

    minutes(): number {
        return Math.trunc(this.starts_at.diffInMinutes(this.ends_at));
    }

    /** Async: reads the `creator` relation when `isPrivate` (PHP's `$private`). */
    async toCard(isPrivate = true): Promise<Record<string, unknown>> {
        const card: Record<string, unknown> = {
            id: this.id,
            startsAt: this.starts_at.toIso8601String(),
            endsAt: this.ends_at.toIso8601String(),
            reason: this.reason,
            state: this.state,
        };
        if (!isPrivate) return card;
        const creator = await this.related<User | null>('creator');
        return { ...card, action: this.action, public: this.public, phase: this.phase, outcome: this.outcome, by: creator?.name ?? null };
    }
}
