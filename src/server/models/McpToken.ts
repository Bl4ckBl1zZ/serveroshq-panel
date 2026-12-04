/**
 * App\Models\McpToken (app/Models/McpToken.php), table `mcp_tokens`.
 *
 * API keys, MCP keys and MCP OAuth tokens (port/FACTS.md §2 token table): keys are
 * `sos_` + Str::random(40), OAuth access `soa_` + 48, refresh `sor_` + 48. Only
 * sha256(secret) is stored (`token_hash`, `refresh_hash`), plus the first 12
 * characters of a key (`token_prefix`). `audience` is `workspace` (MCP) or `api`.
 */
import crypto from 'node:crypto';
import type { Carbon } from '@/server/laravel/carbon';
import { now } from '@/server/laravel/clock';
import { Str } from '@/server/laravel/str';
import type { Builder } from '@/server/orm/Builder';
import { Model } from '@/server/orm/Model';
import type { BelongsTo } from '@/server/orm/relations';
import { McpOAuthClient } from './McpOAuthClient';
import { User } from './User';
import { Workspace } from './Workspace';

export interface McpTokenAttributes {
    id: number;
    workspace_id: number | null;
    user_id: number;
    mcp_oauth_client_id: number | null;
    kind: string;
    name: string;
    scopes: string[];
    token_hash: string;
    token_prefix: string;
    refresh_hash: string | null;
    expires_at: Carbon | null;
    refresh_expires_at: Carbon | null;
    last_used_at: Carbon | null;
    last_used_ip: string | null;
    revoked_at: Carbon | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
    audience: string;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface McpToken extends McpTokenAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class McpToken extends Model {
    static override table = 'mcp_tokens';
    static override phpClass = 'App\\Models\\McpToken';
    static override guarded = ['id'];
    static override hidden = ['token_hash', 'refresh_hash'];
    static override attributeDefaults = { audience: 'workspace' };
    static override casts = {
        scopes: 'array',
        expires_at: 'datetime',
        refresh_expires_at: 'datetime',
        last_used_at: 'datetime',
        revoked_at: 'datetime',
    } as const;

    static readonly KEY_PREFIX = 'sos_';
    static readonly ACCESS_MINUTES = 60;
    static readonly REFRESH_DAYS = 30;
    static readonly WORKSPACE = 'workspace';
    static readonly API = 'api';

    workspace(): BelongsTo<Workspace> {
        return this.belongsTo(Workspace, 'workspace_id', 'id');
    }

    user(): BelongsTo<User> {
        return this.belongsTo(User, 'user_id', 'id');
    }

    client(): BelongsTo<McpOAuthClient> {
        return this.belongsTo(McpOAuthClient, 'mcp_oauth_client_id', 'id');
    }

    static override scopes = {
        active: (query: Builder<McpToken>) => query.whereNull('revoked_at'),
    };

    static hash(secret: string): string {
        return crypto.createHash('sha256').update(secret).digest('hex');
    }

    static secret(kind: string): string {
        if (kind === 'key') return McpToken.KEY_PREFIX + Str.random(40);
        if (kind === 'refresh') return 'sor_' + Str.random(48);
        return 'soa_' + Str.random(48);
    }

    /** A new key for the user in the workspace: [token, plain secret]. The secret is shown once. */
    static async issueKey(workspace: Workspace, user: User, name: string, scopes: string[], audience: string = McpToken.WORKSPACE): Promise<[McpToken, string]> {
        const secret = McpToken.secret('key');
        const token = await McpToken.query().create({
            audience,
            workspace_id: workspace.id,
            user_id: user.id,
            kind: 'key',
            name,
            scopes: normaliseScopes(scopes),
            token_hash: McpToken.hash(secret),
            token_prefix: secret.slice(0, 12),
        });
        return [token, secret];
    }

    /** The unrevoked, unexpired token with this secret. */
    static async findActive(secret: string): Promise<McpToken | null> {
        const token = await McpToken.query().scope('active').where('token_hash', McpToken.hash(secret)).first();
        if (token === null || (token.expires_at != null && token.expires_at.isPast())) return null;
        return token;
    }

    static async revokeFor(workspace: Workspace, user: User): Promise<void> {
        const tokens = await McpToken.query().scope('active').where('workspace_id', workspace.id).where('user_id', user.id).get();
        for (const token of tokens) await token.revoke();
    }

    allows(scope: string): boolean {
        return (this.scopes ?? []).includes(scope);
    }

    async revoke(): Promise<void> {
        if (this.revoked_at == null) await this.forceFill({ revoked_at: now(), refresh_hash: null }).save();
    }

    async label(): Promise<string> {
        if (this.kind !== 'oauth') return this.name;
        return (await this.related<McpOAuthClient | null>('client'))?.name ?? this.name;
    }
}

/** App\Mcp\Scopes (the constants and normalise(), which issueKey needs). */
export const Scopes = {
    READ: 'workspace:read',
    WRITE: 'workspace:write',
    COMMANDS: 'workspace:commands',
    ALL: ['workspace:read', 'workspace:write', 'workspace:commands'],
} as const;

/** Scopes::normalise(): always READ, known scopes only in ALL's order, COMMANDS only with WRITE. */
export function normaliseScopes(requested: string[] | string | null): string[] {
    const list = Array.isArray(requested) ? requested : String(requested ?? '').trim().split(/\s+/).filter((s) => s !== '');
    const wanted = new Set<string>([Scopes.READ, ...list]);
    let scopes: string[] = Scopes.ALL.filter((s) => wanted.has(s));
    if (scopes.includes(Scopes.COMMANDS) && !scopes.includes(Scopes.WRITE)) scopes = scopes.filter((s) => s !== Scopes.COMMANDS);
    return scopes;
}
