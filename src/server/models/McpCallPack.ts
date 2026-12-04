/**
 * App\Models\McpCallPack (app/Models/McpCallPack.php), table `mcp_call_packs`.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';
import type { BelongsTo } from '@/server/orm/relations';
import { Workspace } from './Workspace';

export interface McpCallPackAttributes {
    id: number;
    workspace_id: number;
    period: string;
    calls: number;
    amount: number;
    created_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface McpCallPack extends McpCallPackAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class McpCallPack extends Model {
    static override table = 'mcp_call_packs';
    static override phpClass = 'App\\Models\\McpCallPack';
    static override UPDATED_AT = null;
    static override guarded = ['id'];
    static override casts = {
        calls: 'integer',
        amount: 'integer',
        created_at: 'datetime',
    } as const;

    workspace(): BelongsTo<Workspace> {
        return this.belongsTo(Workspace, 'workspace_id', 'id');
    }
}
