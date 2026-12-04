/**
 * App\Models\McpOAuthCode (app/Models/McpOAuthCode.php), table `mcp_oauth_codes`.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';
import type { BelongsTo } from '@/server/orm/relations';
import { McpOAuthClient } from './McpOAuthClient';
import { User } from './User';
import { Workspace } from './Workspace';

export interface McpOAuthCodeAttributes {
    id: number;
    code_hash: string;
    mcp_oauth_client_id: number;
    user_id: number;
    workspace_id: number | null;
    redirect_uri: string;
    code_challenge: string;
    scopes: string[];
    resource: string;
    expires_at: Carbon;
    used_at: Carbon | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
    audience: string;
    redirect_uri_sent: boolean;
    mcp_token_id: number | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface McpOAuthCode extends McpOAuthCodeAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class McpOAuthCode extends Model {
    static override table = 'mcp_oauth_codes';
    static override phpClass = 'App\\Models\\McpOAuthCode';
    static override guarded = ['id'];
    static override casts = {
        scopes: 'array',
        expires_at: 'datetime',
        used_at: 'datetime',
        redirect_uri_sent: 'boolean',
    } as const;
    /** McpToken::WORKSPACE, inlined so this module doesn't import McpToken at load time. */
    static override attributeDefaults = { audience: 'workspace' };

    client(): BelongsTo<McpOAuthClient> {
        return this.belongsTo(McpOAuthClient, 'mcp_oauth_client_id', 'id');
    }

    user(): BelongsTo<User> {
        return this.belongsTo(User, 'user_id', 'id');
    }

    workspace(): BelongsTo<Workspace> {
        return this.belongsTo(Workspace, 'workspace_id', 'id');
    }
}
