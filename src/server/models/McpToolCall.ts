/**
 * App\Models\McpToolCall (app/Models/McpToolCall.php), table `mcp_tool_calls`.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';
import type { BelongsTo } from '@/server/orm/relations';
import { McpToken } from './McpToken';

export interface McpToolCallAttributes {
    id: number;
    workspace_id: number | null;
    user_id: number | null;
    mcp_token_id: number | null;
    tool: string;
    arguments: Record<string, unknown> | null;
    ok: boolean;
    error: string | null;
    duration_ms: number;
    created_at: Carbon | null;
    via: string;
    status: number | null;
    call_id: string | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface McpToolCall extends McpToolCallAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class McpToolCall extends Model {
    static override table = 'mcp_tool_calls';
    static override phpClass = 'App\\Models\\McpToolCall';
    static override UPDATED_AT = null;
    static override guarded = ['id'];
    static override casts = {
        arguments: 'array',
        ok: 'boolean',
        created_at: 'datetime',
    } as const;

    static readonly KEEP_DAYS = 30;

    token(): BelongsTo<McpToken> {
        return this.belongsTo(McpToken, 'mcp_token_id', 'id');
    }
}
