/**
 * App\Sso\Models\WorkspaceSsoRoleMapping (app/Sso/Models/WorkspaceSsoRoleMapping.php), table
 * `workspace_sso_role_mappings`: an identity provider group and the role it gives.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Workspace } from '@/server/models/Workspace';
import { WorkspaceCustomRole } from '@/server/models/WorkspaceCustomRole';
import { Model } from '@/server/orm/Model';
import type { BelongsTo, HasMany } from '@/server/orm/relations';
import { RoleChoice } from '@/server/support/Workspaces/RoleChoice';

export interface WorkspaceSsoRoleMappingAttributes {
    id: number;
    workspace_id: number;
    group: string;
    role: string;
    custom_role_id: number | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface WorkspaceSsoRoleMapping extends WorkspaceSsoRoleMappingAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class WorkspaceSsoRoleMapping extends Model {
    static override table = 'workspace_sso_role_mappings';
    static override phpClass = 'App\\Sso\\Models\\WorkspaceSsoRoleMapping';
    static override fillable = ['group', 'role', 'custom_role_id'];

    static forWorkspace(workspace: Workspace): HasMany<WorkspaceSsoRoleMapping> {
        return workspace.hasMany(WorkspaceSsoRoleMapping, 'workspace_id', 'id').orderBy('group');
    }

    workspace(): BelongsTo<Workspace> {
        return this.belongsTo(Workspace, 'workspace_id', 'id');
    }

    customRole(): BelongsTo<WorkspaceCustomRole> {
        return this.belongsTo(WorkspaceCustomRole, 'custom_role_id', 'id');
    }

    async toPageProps(): Promise<{ id: number; group: string; role: string; label: string }> {
        const custom = await this.related<WorkspaceCustomRole | null>('customRole');
        return {
            id: this.id,
            group: this.group,
            role: RoleChoice.value(this.role, this.custom_role_id),
            label: custom?.name ?? this.role.charAt(0).toUpperCase() + this.role.slice(1),
        };
    }
}
