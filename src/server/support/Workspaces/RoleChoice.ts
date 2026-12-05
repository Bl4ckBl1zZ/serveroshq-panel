/**
 * App\Support\Workspaces\RoleChoice (app/Support/Workspaces/RoleChoice.php): a role
 * picked in a form, `admin`/`member`/`viewer` or `custom:<id>` (a custom role on
 * top of Viewer).
 *
 *   const choice = await RoleChoice.parse(workspace, 'custom:3');   // RoleChoice, or an error message
 *   RoleChoice.value('viewer', 3)                                    // 'custom:3'
 */
import { WorkspaceRole } from '@/server/enums/WorkspaceRole';
import type { WorkspacePermission } from '@/server/enums/WorkspacePermission';
import { Workspace } from '@/server/models/Workspace';
import type { WorkspaceCustomRole } from '@/server/models/WorkspaceCustomRole';
import { Edition } from '@/server/support/Edition';

export class RoleChoice {
    static phpClass = 'App\\Support\\Workspaces\\RoleChoice';

    private constructor(
        readonly role: WorkspaceRole,
        readonly custom: WorkspaceCustomRole | null,
    ) {}

    static async parse(workspace: Workspace, value: unknown): Promise<RoleChoice | string> {
        const input = typeof value === 'string' ? value : '';

        const m = /^custom:(\d+)$/.exec(input);
        if (m !== null) {
            if (!workspace.hasCustomRoles()) {
                return Edition.selfHosted() ? 'Custom roles need a ServerOS license.' : 'Custom roles aren’t included in this workspace’s plan.';
            }
            const custom = (await workspace.customRoles().find(Number(m[1]))) as WorkspaceCustomRole | null;

            return custom === null ? 'That role no longer exists.' : new RoleChoice(WorkspaceRole.Viewer, custom);
        }

        const role = WorkspaceRole.tryFrom(input);
        if (role === null || !WorkspaceRole.assignable().includes(role as never)) {
            return 'Pick a role.';
        }
        if (WorkspaceRole.isStaffRole(role) && !workspace.hasStaffRoles()) {
            return 'Member and Viewer roles aren’t included in this workspace’s plan.';
        }

        return new RoleChoice(role, null);
    }

    static of(role: WorkspaceRole, custom: WorkspaceCustomRole | null): RoleChoice {
        return new RoleChoice(custom !== null ? WorkspaceRole.Viewer : role, custom);
    }

    matches(role: string, customRoleId: number | null): boolean {
        return this.role === role && (this.custom?.id ?? null) === customRoleId;
    }

    permissions(): WorkspacePermission[] {
        return Workspace.permissionsFor(this.role, this.custom);
    }

    label(): string {
        return this.custom?.name ?? WorkspaceRole.label(this.role);
    }

    static value(role: string, customRoleId: number | null): string {
        return customRoleId !== null && customRoleId !== undefined ? `custom:${customRoleId}` : role;
    }
}
