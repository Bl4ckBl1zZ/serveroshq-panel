/**
 * App\Sso\Models\TrackedSsoSession (app/Sso/Models/TrackedSsoSession.php), table
 * `sso_sessions`: a session signed in through a connection, with what the identity provider
 * names it by, so its logout can end it.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { User } from '@/server/models/User';
import { Model } from '@/server/orm/Model';
import type { BelongsTo } from '@/server/orm/relations';
import { WorkspaceSsoConnection } from './WorkspaceSsoConnection';

export interface TrackedSsoSessionAttributes {
    id: number;
    connection_id: number;
    user_id: number;
    session_id: string;
    saml_name_id: string | null;
    saml_name_id_format: string | null;
    saml_session_index: string | null;
    oidc_sid: string | null;
    oidc_sub: string | null;
    id_token: string | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface TrackedSsoSession extends TrackedSsoSessionAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class TrackedSsoSession extends Model {
    static override table = 'sso_sessions';
    static override phpClass = 'App\\Sso\\Models\\TrackedSsoSession';
    static override guarded = ['id'];
    static override hidden = ['id_token'];
    static override casts = { id_token: 'encrypted' } as const;

    connection(): BelongsTo<WorkspaceSsoConnection> {
        return this.belongsTo(WorkspaceSsoConnection, 'connection_id', 'id');
    }

    user(): BelongsTo<User> {
        return this.belongsTo(User, 'user_id', 'id');
    }
}
