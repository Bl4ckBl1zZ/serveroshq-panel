/**
 * App\Scim\Models\WorkspaceScimToken (app/Scim/Models/WorkspaceScimToken.php), table
 * `workspace_scim_tokens`: the bearer tokens an identity provider provisions a workspace
 * with. A token is `scim_` + Str::random(48); only sha256(secret) is kept (`token_hash`),
 * plus its first 12 characters (`token_prefix`) to tell tokens apart.
 *
 *   const [token, secret] = await WorkspaceScimToken.issue(workspace, user, 'Okta');   // the secret is shown once
 *   await WorkspaceScimToken.findActive(secret);
 */
import crypto from 'node:crypto';
import type { Carbon } from '@/server/laravel/carbon';
import { now } from '@/server/laravel/clock';
import { Str } from '@/server/laravel/str';
import { User } from '@/server/models/User';
import { Workspace } from '@/server/models/Workspace';
import type { Builder } from '@/server/orm/Builder';
import { Model } from '@/server/orm/Model';
import type { BelongsTo, HasMany } from '@/server/orm/relations';

export interface WorkspaceScimTokenAttributes {
    id: number;
    workspace_id: number;
    name: string;
    token_hash: string;
    token_prefix: string;
    last_used_at: Carbon | null;
    last_used_ip: string | null;
    created_by: number | null;
    revoked_at: Carbon | null;
    ceiling: string[] | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface WorkspaceScimToken extends WorkspaceScimTokenAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class WorkspaceScimToken extends Model {
    static override table = 'workspace_scim_tokens';
    static override phpClass = 'App\\Scim\\Models\\WorkspaceScimToken';
    static override guarded = ['id'];
    static override hidden = ['token_hash'];
    static override casts = {
        last_used_at: 'datetime',
        revoked_at: 'datetime',
        ceiling: 'array',
    } as const;

    static readonly PREFIX = 'scim_';
    static readonly MAX = 10;

    static override scopes = {
        active: (query: Builder<WorkspaceScimToken>) => query.whereNull('revoked_at'),
    };

    static forWorkspace(workspace: Workspace): HasMany<WorkspaceScimToken> {
        return workspace.hasMany(WorkspaceScimToken, 'workspace_id', 'id');
    }

    workspace(): BelongsTo<Workspace> {
        return this.belongsTo(Workspace, 'workspace_id', 'id');
    }

    creator(): BelongsTo<User> {
        return this.belongsTo(User, 'created_by', 'id');
    }

    static hash(secret: string): string {
        return crypto.createHash('sha256').update(secret).digest('hex');
    }

    static async issue(workspace: Workspace, by: User | null, name: string): Promise<[WorkspaceScimToken, string]> {
        const secret = WorkspaceScimToken.PREFIX + Str.random(48);
        const token = await WorkspaceScimToken.query().create({
            workspace_id: workspace.id,
            name,
            token_hash: WorkspaceScimToken.hash(secret),
            token_prefix: secret.slice(0, 12),
            created_by: by?.id ?? null,
            ceiling: by === null ? null : await workspace.permissionsOf(by),
        });

        return [token, secret];
    }

    static async findActive(secret: string): Promise<WorkspaceScimToken | null> {
        return WorkspaceScimToken.query().scope('active').where('token_hash', WorkspaceScimToken.hash(secret)).with('workspace').first();
    }

    async revoke(): Promise<void> {
        if (this.revoked_at == null) await this.forceFill({ revoked_at: now() }).save();
    }
}
