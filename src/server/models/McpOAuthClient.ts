/**
 * App\Models\McpOAuthClient (app/Models/McpOAuthClient.php), table `mcp_oauth_clients`.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';
import type { HasMany } from '@/server/orm/relations';
import { McpOAuthCode } from './McpOAuthCode';
import { McpToken } from './McpToken';

export interface McpOAuthClientAttributes {
    id: number;
    client_id: string;
    name: string;
    redirect_uris: string[];
    client_uri: string | null;
    software_id: string | null;
    created_ip: string | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface McpOAuthClient extends McpOAuthClientAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class McpOAuthClient extends Model {
    static override table = 'mcp_oauth_clients';
    static override phpClass = 'App\\Models\\McpOAuthClient';
    static override guarded = ['id'];
    static override casts = {
        redirect_uris: 'array',
    } as const;

    tokens(): HasMany<McpToken> {
        return this.hasMany(McpToken, 'mcp_oauth_client_id', 'id');
    }

    codes(): HasMany<McpOAuthCode> {
        return this.hasMany(McpOAuthCode, 'mcp_oauth_client_id', 'id');
    }

    allowsRedirect(uri: string): boolean {
        return (this.redirect_uris ?? []).includes(uri);
    }
}
