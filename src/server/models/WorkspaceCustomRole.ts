/**
 * App\Models\WorkspaceCustomRole (app/Models/WorkspaceCustomRole.php), table `workspace_custom_roles`.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';
import type { BelongsTo } from '@/server/orm/relations';
import { Workspace } from './Workspace';
import type { WorkspacePermission } from '@/server/enums/WorkspacePermission';

export interface WorkspaceCustomRoleAttributes {
    id: number;
    workspace_id: number;
    name: string;
    description: string | null;
    permissions: string[];
    created_at: Carbon | null;
    updated_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface WorkspaceCustomRole extends WorkspaceCustomRoleAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class WorkspaceCustomRole extends Model {
    static override table = 'workspace_custom_roles';
    static override phpClass = 'App\\Models\\WorkspaceCustomRole';
    static override fillable = ['name', 'description', 'permissions'];
    static override casts = {
        permissions: 'array',
    } as const;

    workspace(): BelongsTo<Workspace> {
        return this.belongsTo(Workspace, 'workspace_id', 'id');
    }

    grants(permission: WorkspacePermission): boolean {
        return (this.permissions ?? []).includes(permission);
    }

    toPageProps(): { id: number; name: string; description: string | null; permissions: string[] } {
        return { id: this.id, name: this.name, description: this.description ?? null, permissions: this.permissions };
    }
}
