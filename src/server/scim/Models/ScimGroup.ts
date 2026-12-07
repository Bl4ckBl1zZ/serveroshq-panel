/**
 * App\Scim\Models\ScimGroup (app/Scim/Models/ScimGroup.php), table `scim_groups`: a group an
 * identity provider pushed to a workspace, with its provisioned members (`scim_group_members`).
 * Groups decide roles through the role mappings (ScimRoles).
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Str } from '@/server/laravel/str';
import { Workspace } from '@/server/models/Workspace';
import { Model } from '@/server/orm/Model';
import type { BelongsTo, BelongsToMany, HasMany } from '@/server/orm/relations';
import { ScimUser } from './ScimUser';

export interface ScimGroupAttributes {
    id: number;
    uuid: string;
    workspace_id: number;
    external_id: string | null;
    display_name: string;
    display_name_key: string;
    created_at: Carbon | null;
    updated_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface ScimGroup extends ScimGroupAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class ScimGroup extends Model {
    static override table = 'scim_groups';
    static override phpClass = 'App\\Scim\\Models\\ScimGroup';
    static override guarded = ['id'];

    protected static override booted(): void {
        this.creating((group: ScimGroup) => {
            if (!group.uuid) group.uuid = Str.uuid();
        });
        this.saving((group: ScimGroup) => {
            group.display_name_key = ScimGroup.key(group.display_name);
        });
    }

    static key(displayName: string): string {
        return displayName.trim().toLowerCase();
    }

    static forWorkspace(workspace: Workspace): HasMany<ScimGroup> {
        return workspace.hasMany(ScimGroup, 'workspace_id', 'id');
    }

    workspace(): BelongsTo<Workspace> {
        return this.belongsTo(Workspace, 'workspace_id', 'id');
    }

    members(): BelongsToMany<ScimUser> {
        return this.belongsToMany(ScimUser, 'scim_group_members', 'scim_group_id', 'scim_user_id').withPivot('created_at');
    }
}
