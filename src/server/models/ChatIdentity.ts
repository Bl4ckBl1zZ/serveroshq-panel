/**
 * App\Models\ChatIdentity (app/Models/ChatIdentity.php), table `chat_identities`.
 *
 * A Telegram or Discord account that a workspace member linked to
 * themselves, so what they press in the chat runs as them.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';
import type { Builder } from '@/server/orm/Builder';
import type { BelongsTo } from '@/server/orm/relations';
import { Membership } from './Membership';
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

    static override scopes = {
        /** Only people who are still members of the workspace they linked in. */
        ofMembers: (query: Builder<ChatIdentity>) =>
            query.whereExists(
                Membership.query().whereColumn('user_workspace.workspace_id', 'chat_identities.workspace_id').whereColumn('user_workspace.user_id', 'chat_identities.user_id'),
            ),
    };

    workspace(): BelongsTo<Workspace> {
        return this.belongsTo(Workspace, 'workspace_id', 'id');
    }

    user(): BelongsTo<User> {
        return this.belongsTo(User, 'user_id', 'id');
    }
}
