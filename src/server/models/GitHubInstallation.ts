/**
 * App\Models\GitHubInstallation (app/Models/GitHubInstallation.php), table `github_installations`.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';
import type { BelongsTo } from '@/server/orm/relations';
import { Workspace } from './Workspace';
import { Cache } from '@/server/laravel/cache';

export interface GitHubInstallationAttributes {
    id: number;
    workspace_id: number;
    installation_id: number;
    account_login: string;
    account_type: string | null;
    connected_by: number | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
    repository_ids: number[] | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface GitHubInstallation extends GitHubInstallationAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class GitHubInstallation extends Model {
    static override table = 'github_installations';
    static override phpClass = 'App\\Models\\GitHubInstallation';
    static override fillable = ['installation_id', 'account_login', 'account_type', 'connected_by', 'repository_ids'];
    static override casts = {
        installation_id: 'integer',
        repository_ids: 'array',
    } as const;

    workspace(): BelongsTo<Workspace> {
        return this.belongsTo(Workspace, 'workspace_id', 'id');
    }

    protected static override booted(): void {
        // Connecting, limiting or disconnecting an account changes the repository list.
        const forget = (installation: GitHubInstallation) => Cache.forget(GitHubInstallation.repositoriesKey(installation.workspace_id));
        this.saved(forget);
        this.deleted(forget);
    }

    /** GitHubApp::repositoriesKey(): the cache key of a workspace's repository list. */
    static repositoriesKey(workspaceId: number): string {
        return `github:repositories:${workspaceId}`;
    }

    allows(repositoryId: number): boolean {
        return this.repository_ids === null || this.repository_ids.includes(repositoryId);
    }
}
