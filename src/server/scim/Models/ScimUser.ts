/**
 * App\Scim\Models\ScimUser (app/Scim/Models/ScimUser.php), table `scim_users`: a person an
 * identity provider provisioned in a workspace, tied to their ServerOS account. `uuid` is the
 * SCIM id the provider keeps; `resource` is what it last sent, less what ServerOS owns (see
 * ScimResources.user). `created_user` says SCIM made the account, rather than finding it.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Str } from '@/server/laravel/str';
import { User } from '@/server/models/User';
import { Workspace } from '@/server/models/Workspace';
import { Model } from '@/server/orm/Model';
import type { BelongsTo, BelongsToMany, HasMany } from '@/server/orm/relations';
import { ScimGroup } from './ScimGroup';

export interface ScimUserAttributes {
    id: number;
    uuid: string;
    workspace_id: number;
    user_id: number;
    external_id: string | null;
    user_name: string;
    user_name_key: string;
    active: boolean;
    created_user: boolean;
    resource: Record<string, unknown> | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface ScimUser extends ScimUserAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class ScimUser extends Model {
    static override table = 'scim_users';
    static override phpClass = 'App\\Scim\\Models\\ScimUser';
    static override guarded = ['id'];
    static override casts = {
        active: 'boolean',
        created_user: 'boolean',
        resource: 'array',
    } as const;

    protected static override booted(): void {
        this.creating((user: ScimUser) => {
            if (!user.uuid) user.uuid = Str.uuid();
        });
        this.saving((user: ScimUser) => {
            user.user_name_key = ScimUser.key(user.user_name);
        });
    }

    static key(userName: string): string {
        return userName.trim().toLowerCase();
    }

    static forWorkspace(workspace: Workspace): HasMany<ScimUser> {
        return workspace.hasMany(ScimUser, 'workspace_id', 'id');
    }

    workspace(): BelongsTo<Workspace> {
        return this.belongsTo(Workspace, 'workspace_id', 'id');
    }

    user(): BelongsTo<User> {
        return this.belongsTo(User, 'user_id', 'id');
    }

    groups(): BelongsToMany<ScimGroup> {
        return this.belongsToMany(ScimGroup, 'scim_group_members', 'scim_user_id', 'scim_group_id');
    }
}
