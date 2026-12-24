/**
 * App\Models\DeploySource (app/Models/DeploySource.php), table `deploy_sources`.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';
import type { BelongsTo } from '@/server/orm/relations';
import { Workspace } from './Workspace';
import { config } from '@/server/laravel/config';
import { storagePath } from '@/server/laravel/paths';

export interface DeploySourceAttributes {
    id: number;
    token: string;
    workspace_id: number;
    user_id: number | null;
    filename: string;
    size: number;
    received: number;
    status: string;
    commit: string | null;
    files: number | null;
    detection: Record<string, unknown> | null;
    expires_at: Carbon;
    created_at: Carbon | null;
    updated_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface DeploySource extends DeploySourceAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class DeploySource extends Model {
    static override table = 'deploy_sources';
    static override phpClass = 'App\\Models\\DeploySource';
    static override fillable = ['token', 'filename', 'size', 'received', 'status', 'commit', 'files', 'detection', 'expires_at'];
    static override casts = {
        detection: 'array',
        expires_at: 'datetime',
    } as const;

    static readonly MAX_BYTES = 1024 * 1024 * 1024;
    static readonly CHUNK_BYTES = 5 * 1024 * 1024;
    static readonly KEEP_HOURS = 24;
    static readonly DAILY_BYTES = 5 * DeploySource.MAX_BYTES;
    static readonly STALLED_MINUTES = 60;

    workspace(): BelongsTo<Workspace> {
        return this.belongsTo(Workspace, 'workspace_id', 'id');
    }

    directory(): string {
        return storagePath('app/private/deploy-sources/' + this.token);
    }

    zipPath(): string {
        return this.directory() + '/upload.zip';
    }

    repoPath(): string {
        return this.directory() + '/repo.git';
    }

    static async fromRepoUrl(url: string | null): Promise<DeploySource | null> {
        const match = /\/api\/deploy-sources\/([A-Za-z0-9]{48})\.git$/.exec(url ?? '');
        if (!match) return null;
        return DeploySource.query().where('token', match[1]).first();
    }

    repoUrl(): string {
        return String(config('app.url') ?? '').replace(/\/+$/, '') + '/api/deploy-sources/' + this.token + '.git';
    }

    usable(): boolean {
        return this.status === 'ready' && this.expires_at.isFuture();
    }

    /**
     * Whether the upload's code is still on the panel: ready, and not pruned
     * yet. It can be past its expiry, since deploy-sources:prune runs hourly
     * and extends an upload an app was last deployed from instead of
     * deleting it. Ask it of such an upload; a new deploy needs usable().
     */
    onHand(): boolean {
        return this.status === 'ready';
    }
}
