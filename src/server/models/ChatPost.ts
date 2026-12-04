/**
 * App\Models\ChatPost (app/Models/ChatPost.php), table `chat_posts`.
 *
 * MassPrunable: `model:prune` deletes what prunable() selects (older than KEEP_DAYS)
 * with one query, without model events.
 *
 * An alert ServerOS posted to the workspace's Telegram chat or a Discord
 * channel. Its buttons point at this row, and the alert that says it's
 * fixed edits the message in place.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';
import { now } from '@/server/laravel/clock';
import type { Builder } from '@/server/orm/Builder';
import type { BelongsTo } from '@/server/orm/relations';
import { Workspace } from './Workspace';

export interface ChatPostAttributes {
    id: number;
    workspace_id: number;
    /** the Discord server it went through; null for the workspace's own Telegram bot */
    integration_id: number | null;
    /** telegram or discord */
    chat: string;
    /** the chat or channel it went to */
    destination: string;
    /** the chat's own id for the message */
    message_id: string | null;
    /** what it's about, like monitor:12, so the recovery finds it */
    thread: string | null;
    event: string;
    subject: string;
    /** open, resolved, sent or failed */
    state: string;
    /** the ids the buttons act on */
    context: Record<string, number | string> | null;
    error: string | null;
    resolved_at: Carbon | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface ChatPost extends ChatPostAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class ChatPost extends Model {
    static override table = 'chat_posts';
    static override phpClass = 'App\\Models\\ChatPost';
    static override guarded = [];
    static override casts = {
        context: 'array',
        resolved_at: 'datetime',
    } as const;

    static readonly OPEN = 'open';
    static readonly RESOLVED = 'resolved';
    static readonly SENT = 'sent';
    static readonly FAILED = 'failed';
    static readonly KEEP_DAYS = 30;
    /** MassPrunable (model:prune deletes in chunks, no model events). */
    static massPrunable = true;

    workspace(): BelongsTo<Workspace> {
        return this.belongsTo(Workspace, 'workspace_id', 'id');
    }

    /** MassPrunable: the rows `model:prune` deletes. */
    prunable(): Builder<ChatPost> {
        return ChatPost.query().where('created_at', '<', now().subDays(ChatPost.KEEP_DAYS));
    }

    contextInt(key: string): number | null {
        const value = this.context?.[key] ?? null;
        return typeof value === 'number' && Number.isInteger(value) ? value : null;
    }

    contextString(key: string): string | null {
        const value = this.context?.[key] ?? null;
        return typeof value === 'string' && value !== '' ? value : null;
    }
}
