/**
 * App\Models\SlackMessage (app/Models/SlackMessage.php), table `slack_messages`.
 *
 * What a Slack alert or deploy notice said (its ChatPost keeps where it went
 * and whether it's open), so it can be drawn again when it's fixed or when
 * someone acts on it: the notes say who did what from its buttons.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';
import { now } from '@/server/laravel/clock';
import type { BelongsTo } from '@/server/orm/relations';
import { ChatPost } from './ChatPost';
import { Integration } from './Integration';

export interface SlackMessageAttributes {
    id: number;
    chat_post_id: number;
    integration_id: number;
    channel: string;
    ts: string;
    /** alert or deploy */
    kind: string;
    /** what it says and what its buttons act on, never secrets */
    payload: Record<string, unknown>;
    notes: { text: string; at: string }[] | null;
    /** the job started from it that it waits on */
    job_id: string | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface SlackMessage extends SlackMessageAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class SlackMessage extends Model {
    static override table = 'slack_messages';
    static override phpClass = 'App\\Models\\SlackMessage';
    static override guarded = [];
    static override casts = {
        payload: 'array',
        notes: 'array',
    } as const;

    static readonly ALERT = 'alert';
    static readonly DEPLOY = 'deploy';
    static readonly NOTES = 5;

    post(): BelongsTo<ChatPost> {
        return this.belongsTo(ChatPost, 'chat_post_id', 'id');
    }

    integration(): BelongsTo<Integration> {
        return this.belongsTo(Integration, 'integration_id', 'id');
    }

    input(key: string): string | null {
        const value = this.payload?.[key] ?? null;
        if (typeof value === 'string' || typeof value === 'number') return String(value);
        if (typeof value === 'boolean') return value ? '1' : '';
        return null;
    }

    note(text: string): void {
        const notes = [...(this.notes ?? []), { text: Array.from(text).slice(0, 300).join(''), at: now().toIso8601String() }];
        this.notes = notes.slice(-SlackMessage.NOTES);
    }
}
