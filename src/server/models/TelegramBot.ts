/**
 * App\Models\TelegramBot (app/Models/TelegramBot.php), table `telegram_bots`.
 *
 * The workspace's own Telegram bot, as ServerOS set it up to answer: the
 * webhook's address (by hook) and the secret Telegram sends back with every
 * update.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';
import type { BelongsTo } from '@/server/orm/relations';
import { Workspace } from './Workspace';

export interface TelegramBotAttributes {
    id: number;
    workspace_id: number;
    hook: string;
    secret: string;
    /** a keyed hash of the token it was set up with, to tell when it changed */
    token_hash: string;
    /** the bot's @name, without the @ */
    username: string | null;
    /** on, failed or unreachable */
    state: string;
    error: string | null;
    last_update_id: number | null;
    registered_at: Carbon | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface TelegramBot extends TelegramBotAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class TelegramBot extends Model {
    static override table = 'telegram_bots';
    static override phpClass = 'App\\Models\\TelegramBot';
    static override guarded = [];
    static override hidden = ['secret', 'token_hash'];
    static override casts = {
        secret: 'encrypted',
        last_update_id: 'integer',
        registered_at: 'datetime',
    } as const;

    static readonly ON = 'on';
    static readonly FAILED = 'failed';
    static readonly UNREACHABLE = 'unreachable';

    workspace(): BelongsTo<Workspace> {
        return this.belongsTo(Workspace, 'workspace_id', 'id');
    }

    answers(): boolean {
        return this.state === TelegramBot.ON;
    }
}
