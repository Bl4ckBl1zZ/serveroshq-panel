/**
 * App\Sso\Models\SsoIdentity (app/Sso/Models/SsoIdentity.php), table `sso_identities`: an
 * account linked to a connection, by the identity provider's subject.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { User } from '@/server/models/User';
import { Model } from '@/server/orm/Model';
import type { BelongsTo } from '@/server/orm/relations';
import { WorkspaceSsoConnection } from './WorkspaceSsoConnection';

export interface SsoIdentityAttributes {
    id: number;
    connection_id: number;
    user_id: number;
    subject: string;
    email: string;
    last_login_at: Carbon | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface SsoIdentity extends SsoIdentityAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class SsoIdentity extends Model {
    static override table = 'sso_identities';
    static override phpClass = 'App\\Sso\\Models\\SsoIdentity';
    static override fillable = ['connection_id', 'user_id', 'subject', 'email', 'last_login_at'];
    static override casts = { last_login_at: 'datetime' } as const;

    user(): BelongsTo<User> {
        return this.belongsTo(User, 'user_id', 'id');
    }

    connection(): BelongsTo<WorkspaceSsoConnection> {
        return this.belongsTo(WorkspaceSsoConnection, 'connection_id', 'id');
    }
}
