/**
 * App\Models\GitHubAppSetting (app/Models/GitHubAppSetting.php), table `github_app_settings`.
 *
 * The GitHub App a self-hosted install made for itself, saved from Settings ›
 * General. One row at most; GITHUB_APP_* settings in .env win over it.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';
import type { BelongsTo } from '@/server/orm/relations';
import { User } from './User';

export interface GitHubAppSettingAttributes {
    id: number;
    app_id: string;
    slug: string;
    name: string | null;
    owner_login: string | null;
    html_url: string | null;
    client_id: string;
    client_secret: string;
    private_key: string;
    webhook_secret: string | null;
    created_by: number | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface GitHubAppSetting extends GitHubAppSettingAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class GitHubAppSetting extends Model {
    static override table = 'github_app_settings';
    static override phpClass = 'App\\Models\\GitHubAppSetting';
    static override guarded = ['id'];
    static override hidden = ['client_secret', 'private_key', 'webhook_secret'];
    static override casts = {
        client_secret: 'encrypted',
        private_key: 'encrypted',
        webhook_secret: 'encrypted',
    } as const;

    creator(): BelongsTo<User> {
        return this.belongsTo(User, 'created_by', 'id');
    }
}
