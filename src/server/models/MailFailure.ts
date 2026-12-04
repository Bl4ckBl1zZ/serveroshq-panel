/**
 * App\Models\MailFailure (app/Models/MailFailure.php), table `mail_failures`.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';

export interface MailFailureAttributes {
    id: number;
    mailer: string;
    error: string;
    created_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface MailFailure extends MailFailureAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class MailFailure extends Model {
    static override table = 'mail_failures';
    static override phpClass = 'App\\Models\\MailFailure';
    static override UPDATED_AT = null;
    static override fillable = ['mailer', 'error'];
    static override casts = {
        created_at: 'datetime',
    } as const;
}
