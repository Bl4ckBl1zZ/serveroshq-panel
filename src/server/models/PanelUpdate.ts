/**
 * App\Models\PanelUpdate (app/Models/PanelUpdate.php), table `panel_updates`.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { now } from '@/server/laravel/clock';
import { Model } from '@/server/orm/Model';
import type { BelongsTo } from '@/server/orm/relations';
import { User } from './User';
import { Workspace } from './Workspace';

export interface PanelUpdateAttributes {
    id: number;
    version: string;
    from_version: string;
    status: string;
    workspace_id: number | null;
    requested_by: number | null;
    error: string | null;
    run_at: Carbon | null;
    started_at: Carbon | null;
    finished_at: Carbon | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface PanelUpdate extends PanelUpdateAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class PanelUpdate extends Model {
    static override table = 'panel_updates';
    static override phpClass = 'App\\Models\\PanelUpdate';
    static override guarded = ['id'];
    static override casts = {
        run_at: 'datetime',
        started_at: 'datetime',
        finished_at: 'datetime',
    } as const;

    static readonly REQUESTED = 'requested';
    static readonly RUNNING = 'running';
    static readonly DONE = 'done';
    static readonly FAILED = 'failed';
    static readonly CANCELLED = 'cancelled';

    workspace(): BelongsTo<Workspace> {
        return this.belongsTo(Workspace, 'workspace_id', 'id');
    }

    requester(): BelongsTo<User> {
        return this.belongsTo(User, 'requested_by', 'id');
    }

    pending(): boolean {
        return this.status === PanelUpdate.REQUESTED || this.status === PanelUpdate.RUNNING;
    }

    async fail(error: string): Promise<void> {
        // mb_substr: the first 500 characters, not bytes.
        await this.update({ status: PanelUpdate.FAILED, error: Array.from(error).slice(0, 500).join(''), finished_at: now() });
    }
}
