/**
 * App\Sso\GroupRoles (app/Sso/GroupRoles.php): the role a person's identity provider groups give
 * them through the workspace's role mappings; the highest wins, and a mapping the workspace can't
 * use any more (a custom role without custom roles, a staff role without staff roles) is skipped.
 */
import { WorkspaceRole } from '@/server/enums/WorkspaceRole';
import type { Workspace } from '@/server/models/Workspace';
import type { WorkspaceCustomRole } from '@/server/models/WorkspaceCustomRole';
import { RoleChoice } from '@/server/support/Workspaces/RoleChoice';
import { WorkspaceSsoRoleMapping } from './models/WorkspaceSsoRoleMapping';

export class GroupRoles {
    static phpClass = 'App\\Sso\\GroupRoles';

    static async resolve(workspace: Workspace, groups: unknown[]): Promise<RoleChoice | null> {
        const wanted = new Set<string>();
        for (const group of groups) {
            if (typeof group === 'string' || (typeof group === 'number' && Number.isInteger(group))) {
                const key = GroupRoles.key(String(group));
                if (key !== '') wanted.add(key);
            }
        }
        if (wanted.size === 0) return null;

        const customRoles = workspace.hasCustomRoles();
        const staffRoles = workspace.hasStaffRoles();

        let best: [number, RoleChoice] | null = null;
        const mappings = await WorkspaceSsoRoleMapping.forWorkspace(workspace).with('customRole').get();
        for (const mapping of mappings) {
            if (!wanted.has(GroupRoles.key(mapping.group))) continue;
            const choice = await GroupRoles.choice(mapping, customRoles, staffRoles);
            if (choice === null) continue;
            const rank = GroupRoles.rank(choice);
            if (best === null || rank > best[0]) best = [rank, choice];
        }
        return best?.[1] ?? null;
    }

    static key(group: string): string {
        return group.trim().toLowerCase();
    }

    static rank(choice: RoleChoice): number {
        if (choice.custom !== null) return 15;
        switch (choice.role) {
            case WorkspaceRole.Owner:
                return 40;
            case WorkspaceRole.Admin:
                return 30;
            case WorkspaceRole.Member:
                return 20;
            default:
                return 10;
        }
    }

    private static async choice(mapping: WorkspaceSsoRoleMapping, customRoles: boolean, staffRoles: boolean): Promise<RoleChoice | null> {
        if (mapping.custom_role_id !== null) {
            const custom = await mapping.related<WorkspaceCustomRole | null>('customRole');
            return customRoles && custom ? RoleChoice.of(WorkspaceRole.Viewer, custom) : null;
        }
        const role = WorkspaceRole.tryFrom(mapping.role);
        if (role === null || !WorkspaceRole.assignable().includes(role) || (WorkspaceRole.isStaffRole(role) && !staffRoles)) return null;
        return RoleChoice.of(role, null);
    }
}
