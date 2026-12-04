/**
 * App\Models\WorkspaceLogStore (app/Models/WorkspaceLogStore.php), table `workspace_log_stores`.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';
import type { BelongsTo } from '@/server/orm/relations';
import { Workspace } from './Workspace';

export interface WorkspaceLogStoreAttributes {
    id: number;
    workspace_id: number;
    driver: string;
    host: string;
    port: number;
    database: string;
    username: string;
    password: string;
    enabled: boolean;
    prune: boolean;
    status: string;
    last_error: string | null;
    last_ok_at: Carbon | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface WorkspaceLogStore extends WorkspaceLogStoreAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class WorkspaceLogStore extends Model {
    static override table = 'workspace_log_stores';
    static override phpClass = 'App\\Models\\WorkspaceLogStore';
    static override guarded = ['id'];
    static override hidden = ['password'];
    static override casts = {
        password: 'encrypted',
        port: 'integer',
        enabled: 'boolean',
        prune: 'boolean',
        last_ok_at: 'datetime',
    } as const;

    workspace(): BelongsTo<Workspace> {
        return this.belongsTo(Workspace, 'workspace_id', 'id');
    }
}
