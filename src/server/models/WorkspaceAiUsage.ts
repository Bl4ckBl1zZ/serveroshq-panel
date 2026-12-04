/**
 * App\Models\WorkspaceAiUsage (app/Models/WorkspaceAiUsage.php), table `workspace_ai_usage`.
 *
 * Tokens a workspace's own AI keys used in a day, per provider, model and feature.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';

export interface WorkspaceAiUsageAttributes {
    id: number;
    workspace_id: number;
    /** a Y-m-d date */
    day: string;
    provider: string;
    model: string;
    feature: string;
    requests: number;
    input_tokens: number;
    output_tokens: number;
    created_at: Carbon | null;
    updated_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface WorkspaceAiUsage extends WorkspaceAiUsageAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class WorkspaceAiUsage extends Model {
    static override table = 'workspace_ai_usage';
    static override phpClass = 'App\\Models\\WorkspaceAiUsage';
    static override guarded = ['id'];
    static override casts = {
        requests: 'integer',
        input_tokens: 'integer',
        output_tokens: 'integer',
    } as const;
}
