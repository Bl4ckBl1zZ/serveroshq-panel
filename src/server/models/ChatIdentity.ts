/**
 * App\Models\ChatIdentity (app/Models/ChatIdentity.php), table `chat_identities`.
 *
 * A Telegram or Discord account that a workspace member linked to
 * themselves, so what they press in the chat runs as them.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';
import type { BelongsTo } from '@/server/orm/relations';
import { User } from './User';
import { Workspace } from './Workspace';

export interface ChatIdentityAttributes {
    id: number;
    workspace_id: number;
    user_id: number;
    /** telegram or discord */
    chat: string;
    /** the chat's id for the person */
    external_id: string;
    /** their name there, as it was when they linked */
    external_name: string | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface ChatIdentity extends ChatIdentityAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class ChatIdentity extends Model {
    static override table = 'chat_identities';
    static override phpClass = 'App\\Models\\ChatIdentity';
    static override guarded = [];

    workspace(): BelongsTo<Workspace> {
        return this.belongsTo(Workspace, 'workspace_id', 'id');
    }

    user(): BelongsTo<User> {
        return this.belongsTo(User, 'user_id', 'id');
    }
}
