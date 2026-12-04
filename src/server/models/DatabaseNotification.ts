/**
 * Illuminate\Notifications\DatabaseNotification, table `notifications`.
 *
 * Only here so User::notifications() (from Laravel's Notifiable trait) resolves to
 * a model. The app sends every notification by mail and has no `notifications`
 * table (port/manifest/schema.sql), so querying this relation fails like it would in PHP.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';
import type { MorphTo } from '@/server/orm/relations';

export interface DatabaseNotificationAttributes {
    id: string;
    type: string;
    notifiable_type: string;
    notifiable_id: number;
    data: Record<string, unknown>;
    read_at: Carbon | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface DatabaseNotification extends DatabaseNotificationAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class DatabaseNotification extends Model {
    static override table = 'notifications';
    static override phpClass = 'Illuminate\\Notifications\\DatabaseNotification';
    static override keyType = 'string' as const;
    static override incrementing = false;
    static override guarded = [];
    static override casts = {
        data: 'array',
        read_at: 'datetime',
    } as const;

    notifiable(): MorphTo {
        return this.morphTo('notifiable', 'notifiable_type', 'notifiable_id');
    }
}
