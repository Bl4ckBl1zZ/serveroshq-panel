/**
 * App\Models\GitLabProjectHook (app/Models/GitLabProjectHook.php), table `gitlab_project_hooks`.
 *
 * The webhook ServerOS added to a GitLab project so pushes to it deploy the
 * apps made from it. GitLab sends the secret back in X-Gitlab-Token.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';
import type { BelongsTo } from '@/server/orm/relations';
import { Integration } from './Integration';

export interface GitLabProjectHookAttributes {
    id: number;
    uuid: string;
    integration_id: number;
    project_id: number;
    /** the project's path, like group/app */
    project: string;
    hook_id: number;
    secret: string;
    last_push_at: Carbon | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface GitLabProjectHook extends GitLabProjectHookAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class GitLabProjectHook extends Model {
    static override table = 'gitlab_project_hooks';
    static override phpClass = 'App\\Models\\GitLabProjectHook';
    static override guarded = [];
    static override hidden = ['secret'];
    static override casts = {
        secret: 'encrypted',
        project_id: 'integer',
        hook_id: 'integer',
        last_push_at: 'datetime',
    } as const;

    integration(): BelongsTo<Integration> {
        return this.belongsTo(Integration, 'integration_id', 'id');
    }
}
