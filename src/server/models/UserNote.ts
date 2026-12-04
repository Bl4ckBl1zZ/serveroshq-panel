/**
 * App\Models\UserNote (app/Models/UserNote.php), table `user_notes`.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';
import type { BelongsTo } from '@/server/orm/relations';
import { User } from './User';

export interface UserNoteAttributes {
    id: number;
    user_id: number;
    author_id: number | null;
    author_name: string | null;
    body: string;
    created_at: Carbon | null;
    updated_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface UserNote extends UserNoteAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class UserNote extends Model {
    static override table = 'user_notes';
    static override phpClass = 'App\\Models\\UserNote';
    static override guarded = ['id'];

    static readonly MAX_LENGTH = 2000;

    user(): BelongsTo<User> {
        return this.belongsTo(User, 'user_id', 'id');
    }

    author(): BelongsTo<User> {
        return this.belongsTo(User, 'author_id', 'id');
    }
}
