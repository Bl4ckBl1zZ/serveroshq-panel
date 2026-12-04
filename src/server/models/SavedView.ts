/**
 * App\Models\SavedView (app/Models/SavedView.php), table `saved_views`.
 */
import type { Carbon } from '@/server/laravel/carbon';
import type { Builder } from '@/server/orm/Builder';
import { Model } from '@/server/orm/Model';
import type { BelongsTo } from '@/server/orm/relations';
import { User } from './User';
import { Workspace } from './Workspace';

export interface SavedViewAttributes {
    id: number;
    workspace_id: number;
    user_id: number;
    page: string;
    name: string;
    filters: Record<string, unknown>;
    position: number;
    created_at: Carbon | null;
    updated_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface SavedView extends SavedViewAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class SavedView extends Model {
    static override table = 'saved_views';
    static override phpClass = 'App\\Models\\SavedView';
    static override guarded = ['id'];
    static override casts = {
        filters: 'array',
        position: 'integer',
    } as const;

    static readonly MAX_PER_PAGE = 20;

    static override scopes = {
        ownedBy: (q: Builder<SavedView>, workspace: Workspace, user: User, page: string) => q.where('workspace_id', workspace.id).where('user_id', user.id).where('page', page),
    };

    workspace(): BelongsTo<Workspace> {
        return this.belongsTo(Workspace, 'workspace_id', 'id');
    }

    user(): BelongsTo<User> {
        return this.belongsTo(User, 'user_id', 'id');
    }
}
