/**
 * App\Models\WorkspaceAiModel (app/Models/WorkspaceAiModel.php), table `workspace_ai_models`.
 *
 * The provider and model a workspace picked for one of its AI features, like Ask AI.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';
import type { BelongsTo } from '@/server/orm/relations';
import { User } from './User';

export interface WorkspaceAiModelAttributes {
    id: number;
    workspace_id: number;
    feature: string;
    provider: string;
    model: string;
    user_id: number | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface WorkspaceAiModel extends WorkspaceAiModelAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class WorkspaceAiModel extends Model {
    static override table = 'workspace_ai_models';
    static override phpClass = 'App\\Models\\WorkspaceAiModel';
    static override guarded = ['id'];

    user(): BelongsTo<User> {
        return this.belongsTo(User, 'user_id', 'id');
    }
}
