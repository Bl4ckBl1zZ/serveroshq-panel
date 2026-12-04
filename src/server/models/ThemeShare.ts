/**
 * App\Models\ThemeShare (app/Models/ThemeShare.php), table `theme_shares`.
 *
 * A copy of a workspace's dashboard theme anyone with the link can see and add to their own workspace.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';
import { config } from '@/server/laravel/config';
import type { BelongsTo } from '@/server/orm/relations';
import { Workspace } from './Workspace';

export interface ThemeShareAttributes {
    id: number;
    token: string;
    workspace_id: number;
    user_id: number | null;
    name: string;
    css: string;
    imports: number;
    created_at: Carbon | null;
    updated_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface ThemeShare extends ThemeShareAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class ThemeShare extends Model {
    static override table = 'theme_shares';
    static override phpClass = 'App\\Models\\ThemeShare';
    static override fillable = ['token', 'name', 'css', 'user_id'];

    workspace(): BelongsTo<Workspace> {
        return this.belongsTo(Workspace, 'workspace_id', 'id');
    }

    url(): string {
        return `${String(config('app.url') ?? '').replace(/\/+$/, '')}/themes/${this.token}`;
    }
}
