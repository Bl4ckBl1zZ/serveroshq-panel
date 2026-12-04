/**
 * Workspace role and permission lookups the policies and shared props need
 * (App\Models\Workspace::hasMember / roleOf / allows / permissionsOf and the
 * WorkspaceRole / WorkspacePermission enums).
 *
 * The model's own methods win when the models port provides them; otherwise the
 * `user_workspace` pivot is read directly. That fallback knows built-in roles
 * only: custom roles (an entitlement, `Workspace::hasCustomRoles()`) need the
 * model port (listed in port/stubs/http.md).
 */
import { db } from '@/server/db';
import type { Model } from '@/server/orm/Model';

export type WorkspaceRole = 'owner' | 'admin' | 'member' | 'viewer';
export type WorkspacePermission = 'manage-billing' | 'manage-settings' | 'manage-members' | 'manage-machines';

export const WORKSPACE_PERMISSIONS: WorkspacePermission[] = ['manage-billing', 'manage-settings', 'manage-members', 'manage-machines'];

/** WorkspaceRole::permissions(). */
export function rolePermissions(role: WorkspaceRole): WorkspacePermission[] {
    switch (role) {
        case 'owner':
            return [...WORKSPACE_PERMISSIONS];
        case 'admin':
            return ['manage-settings', 'manage-members', 'manage-machines'];
        case 'member':
            return ['manage-machines'];
        default:
            return [];
    }
}

/* eslint-disable @typescript-eslint/no-explicit-any */
type AnyModel = Model & Record<string, any>;

function enumValue(v: unknown): string | null {
    if (v === null || v === undefined) return null;
    if (typeof v === 'string') return v;
    if (typeof v === 'object' && 'value' in (v as object)) return String((v as { value: unknown }).value);
    return String(v);
}

async function pivotRow(workspace: AnyModel, user: AnyModel): Promise<{ role: string; custom_role_id: number | null } | undefined> {
    return (await db()
        .selectFrom('user_workspace')
        .select(['role', 'custom_role_id'])
        .where('workspace_id', '=', workspace.getKey() as number)
        .where('user_id', '=', user.getKey() as number)
        .executeTakeFirst()) as { role: string; custom_role_id: number | null } | undefined;
}

export async function hasMember(workspace: AnyModel, user: AnyModel): Promise<boolean> {
    if (typeof workspace.hasMember === 'function') return Boolean(await workspace.hasMember(user));
    return (await pivotRow(workspace, user)) !== undefined;
}

export async function roleOf(workspace: AnyModel, user: AnyModel): Promise<WorkspaceRole | null> {
    if (typeof workspace.roleOf === 'function') return enumValue(await workspace.roleOf(user)) as WorkspaceRole | null;
    const row = await pivotRow(workspace, user);
    const role = row?.role ?? null;
    return role && ['owner', 'admin', 'member', 'viewer'].includes(role) ? (role as WorkspaceRole) : null;
}

/** Workspace::permissionsOf($user) as string values. */
export async function permissionsOf(workspace: AnyModel, user: AnyModel): Promise<WorkspacePermission[]> {
    if (typeof workspace.permissionsOf === 'function') return ((await workspace.permissionsOf(user)) as unknown[]).map((p) => enumValue(p) as WorkspacePermission);
    const role = await roleOf(workspace, user);
    return role === null ? [] : rolePermissions(role);
}

/** Workspace::allows($user, $permission). */
export async function allows(workspace: AnyModel, user: AnyModel, permission: WorkspacePermission): Promise<boolean> {
    if (typeof workspace.allows === 'function') return Boolean(await workspace.allows(user, permission));
    return (await permissionsOf(workspace, user)).includes(permission);
}
