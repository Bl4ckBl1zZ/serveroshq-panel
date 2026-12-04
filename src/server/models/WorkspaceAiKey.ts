/**
 * App\Models\WorkspaceAiKey (app/Models/WorkspaceAiKey.php), table `workspace_ai_keys`.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';
import type { BelongsTo } from '@/server/orm/relations';
import { User } from './User';
import { Workspace } from './Workspace';

export interface WorkspaceAiKeyAttributes {
    id: number;
    workspace_id: number;
    provider: string;
    key: string;
    hint: string;
    model: string | null;
    user_id: number | null;
    verified_at: Carbon | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
    base_url: string | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface WorkspaceAiKey extends WorkspaceAiKeyAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class WorkspaceAiKey extends Model {
    static override table = 'workspace_ai_keys';
    static override phpClass = 'App\\Models\\WorkspaceAiKey';
    static override guarded = ['id'];
    static override hidden = ['key'];
    static override casts = {
        key: 'encrypted',
        verified_at: 'datetime',
    } as const;

    workspace(): BelongsTo<Workspace> {
        return this.belongsTo(Workspace, 'workspace_id', 'id');
    }

    user(): BelongsTo<User> {
        return this.belongsTo(User, 'user_id', 'id');
    }
}
