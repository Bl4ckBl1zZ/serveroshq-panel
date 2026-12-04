/**
 * App\Models\StatusIncident (app/Models/StatusIncident.php), table `status_incidents`.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';
import { now } from '@/server/laravel/clock';
import type { Builder } from '@/server/orm/Builder';
import type { BelongsTo, HasMany } from '@/server/orm/relations';
import { Machine } from './Machine';
import { StatusIncidentUpdate } from './StatusIncidentUpdate';
import { Workspace } from './Workspace';

export interface StatusIncidentAttributes {
    id: number;
    workspace_id: number;
    machine_id: number | null;
    title: string;
    impact: string;
    state: string;
    user_id: number | null;
    started_at: Carbon;
    resolved_at: Carbon | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface StatusIncident extends StatusIncidentAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class StatusIncident extends Model {
    static override table = 'status_incidents';
    static override phpClass = 'App\\Models\\StatusIncident';
    static override guarded = ['id'];
    static override casts = {
        started_at: 'immutable_datetime',
        resolved_at: 'immutable_datetime',
    } as const;

    static override scopes = {
        shown: (q: Builder<StatusIncident>) => q.where((w: Builder<StatusIncident>) => w.whereNull('resolved_at').orWhere('resolved_at', '>=', now().subDays(StatusIncident.KEEP_DAYS))),
    };

    static readonly IMPACTS = ['degraded', 'partial', 'major'] as const;
    static readonly STATES = ['investigating', 'identified', 'monitoring', 'resolved'] as const;
    static readonly KEEP_DAYS = 14;

    workspace(): BelongsTo<Workspace> {
        return this.belongsTo(Workspace, 'workspace_id', 'id');
    }

    machine(): BelongsTo<Machine> {
        return this.belongsTo(Machine, 'machine_id', 'id');
    }

    updates(): HasMany<StatusIncidentUpdate> {
        return this.hasMany(StatusIncidentUpdate, 'status_incident_id', 'id').latest('created_at').latest('id');
    }

    open(): boolean {
        return this.resolved_at == null;
    }

    /** Async: reads the `machine` and `updates` relations. */
    async toReport(withMachine = false): Promise<{
        id: number;
        title: string;
        impact: string;
        state: string;
        machine: string | null;
        startedAt: string;
        resolvedAt: string | null;
        updates: { state: string; message: string; at: string }[];
    }> {
        const machine = withMachine ? await this.related<Machine | null>('machine') : null;
        const updates = await this.related<StatusIncidentUpdate[]>('updates');
        return {
            id: this.id,
            title: this.title,
            impact: this.impact,
            state: this.state,
            machine: machine?.name ?? null,
            startedAt: this.started_at.toIso8601String(),
            resolvedAt: this.resolved_at?.toIso8601String() ?? null,
            updates: updates.map((u) => ({ state: u.state, message: u.message, at: (u.created_at ?? now()).toIso8601String() })),
        };
    }
}
