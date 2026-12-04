/**
 * App\Models\WorkspaceDomain (app/Models/WorkspaceDomain.php), table `workspace_domains`.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';
import type { BelongsTo } from '@/server/orm/relations';
import { Workspace } from './Workspace';

export interface WorkspaceDomainAttributes {
    id: number;
    workspace_id: number;
    purpose: string;
    hostname: string | null;
    path: string | null;
    status_page_slug: string | null;
    cloudflare_id: string | null;
    state: string;
    ssl_state: string | null;
    verification: Record<string, unknown> | null;
    error: string | null;
    verified_at: Carbon | null;
    checked_at: Carbon | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface WorkspaceDomain extends WorkspaceDomainAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class WorkspaceDomain extends Model {
    static override table = 'workspace_domains';
    static override phpClass = 'App\\Models\\WorkspaceDomain';
    static override guarded = ['id'];
    static override casts = {
        verification: 'array',
        verified_at: 'datetime',
        checked_at: 'datetime',
    } as const;

    static readonly DASHBOARD = 'dashboard';
    static readonly STATUS = 'status';

    active(): boolean {
        return this.state === 'active';
    }

    /** Served on a path of ServerOS's own host rather than its own hostname. */
    onPath(): boolean {
        return this.hostname === null && this.path !== null;
    }

    workspace(): BelongsTo<Workspace> {
        return this.belongsTo(Workspace, 'workspace_id', 'id');
    }
}
