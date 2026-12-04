/**
 * App\Enums\WorkspaceRole.
 *
 * `description()` and `toPageProps()` take Edition::withoutBilling() as an
 * argument: it depends on the Extensions upgrade link, ported with extensions.
 */
import { backedEnum, type EnumValue } from './enum';
import { WorkspacePermission } from './WorkspacePermission';

const cases = { Owner: 'owner', Admin: 'admin', Member: 'member', Viewer: 'viewer' } as const;
type Role = (typeof cases)[keyof typeof cases];

function permissions(role: Role): WorkspacePermission[] {
    switch (role) {
        case cases.Owner:
            return WorkspacePermission.cases();
        case cases.Admin:
            return [WorkspacePermission.ManageSettings, WorkspacePermission.ManageMembers, WorkspacePermission.ManageMachines];
        case cases.Member:
            return [WorkspacePermission.ManageMachines];
        case cases.Viewer:
            return [];
    }
}

function isStaffRole(role: Role): boolean {
    return role === cases.Member || role === cases.Viewer;
}

function label(role: Role): string {
    return { owner: 'Owner', admin: 'Admin', member: 'Member', viewer: 'Viewer' }[role];
}

function description(role: Role, withoutBilling: boolean): string {
    if (withoutBilling && (role === cases.Owner || role === cases.Admin)) {
        return role === cases.Owner ? 'Full access, including deleting the workspace.' : 'Everything except deleting the workspace.';
    }
    return {
        owner: 'Full access, including billing.',
        admin: 'Everything except billing.',
        member: 'Works with machines and services.',
        viewer: 'Read-only access.',
    }[role];
}

export interface WorkspaceRolePageProps {
    value: string;
    label: string;
    description: string;
    staff: boolean;
    permissions: string[];
}

export const WorkspaceRole = backedEnum('App\\Enums\\WorkspaceRole', cases, {
    label,
    /** PHP description(): pass `Edition::withoutBilling()`. */
    description,
    permissions,
    can(role: Role, permission: WorkspacePermission): boolean {
        return permissions(role).includes(permission);
    },
    isStaffRole,
    assignable(): Role[] {
        return [cases.Admin, cases.Member, cases.Viewer];
    },
    /** PHP toPageProps(): pass `Edition::withoutBilling()`. */
    toPageProps(role: Role, withoutBilling: boolean): WorkspaceRolePageProps {
        const offered = WorkspacePermission.offered(withoutBilling);
        return {
            value: role,
            label: label(role),
            description: description(role, withoutBilling),
            staff: isStaffRole(role),
            permissions: permissions(role).filter((p) => offered.includes(p)),
        };
    },
});
export type WorkspaceRole = EnumValue<typeof WorkspaceRole>;
