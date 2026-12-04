/**
 * App\Http\Controllers\WorkspaceCustomRoleController (app/Http/Controllers/WorkspaceCustomRoleController.php):
 * a workspace's own roles (Scale). Nobody can make or change a role with more access than their own.
 *
 *   store    POST    {workspace}/settings/roles         workspace.roles.store    #[Audited]
 *   update   PUT     {workspace}/settings/roles/{role}  workspace.roles.update   #[Audited]
 *   destroy  DELETE  {workspace}/settings/roles/{role}  workspace.roles.destroy  #[Audited]
 */
import { Gate } from '@/server/auth/gate';
import { WorkspacePermission } from '@/server/enums/WorkspacePermission';
import { WorkspaceRole } from '@/server/enums/WorkspaceRole';
import { Rule, ValidationException } from '@/server/laravel/validation';
import { Activity } from '@/server/models/Activity';
import type { User } from '@/server/models/User';
import { Workspace } from '@/server/models/Workspace';
import type { WorkspaceCustomRole } from '@/server/models/WorkspaceCustomRole';
import { Audited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { Edition } from '@/server/support/Edition';
import { Inertia } from '../inertia';
import { back } from '../redirect';
import type { Request } from '../Request';
import { abortUnless } from '../responses';
import type { Handler } from '../types';

export const audit: ControllerAudit = { store: Audited, update: Audited, destroy: Audited };

export const store: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const data = await validated(req, workspace);
    const role = (await workspace.customRoles().create(data)) as WorkspaceCustomRole;
    await Activity.record(workspace, 'role.create', role.name);

    Inertia.flash('toast', { type: 'success', message: `Added the ${role.name} role.` });

    return back();
};

export const update: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const role = req.routeParameter<WorkspaceCustomRole>('role');
    abortUnless(role.workspace_id === workspace.id, 404);
    await role.update(await validated(req, workspace, role));
    await Activity.record(workspace, 'role.update', role.name);

    Inertia.flash('toast', { type: 'success', message: `Saved the ${role.name} role.` });

    return back();
};

export const destroy: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const role = req.routeParameter<WorkspaceCustomRole>('role');
    await Gate.authorize('manageMembers', workspace);
    abortUnless(role.workspace_id === workspace.id, 404);
    if (!(await workspace.canGrant(req.user<User>()!, Workspace.permissionsFor(WorkspaceRole.Viewer, role), await Edition.withoutBilling()))) {
        throw ValidationException.withMessages({ role: 'This role has access you don’t, so you can’t delete it.' });
    }

    await role.delete();
    await Activity.record(workspace, 'role.delete', role.name);

    Inertia.flash('toast', { type: 'success', message: `Deleted the ${role.name} role. Its members are Viewers now.` });

    return back();
};

async function validated(
    req: Request,
    workspace: Workspace,
    role: WorkspaceCustomRole | null = null,
): Promise<{ name: string; description: string | null; permissions: string[] }> {
    await Gate.authorize('manageMembers', workspace);
    abortUnless(workspace.hasCustomRoles(), 403, Edition.selfHosted() ? 'Custom roles need a ServerOS license.' : 'Custom roles are on Scale.');

    const data = await req.validate(
        {
            name: [
                'required',
                'string',
                'max:40',
                Rule.notIn(['Owner', 'Admin', 'Member', 'Viewer', 'owner', 'admin', 'member', 'viewer']),
                Rule.unique('workspace_custom_roles').where('workspace_id', workspace.id).ignore(role?.id ?? null),
            ],
            description: ['nullable', 'string', 'max:160'],
            permissions: ['present', 'array'],
            'permissions.*': [Rule.enum(WorkspacePermission)],
        },
        {
            'name.not_in': 'That name is taken by a built-in role.',
            'name.unique': 'There’s already a role with that name.',
        },
    );

    const user = req.user<User>()!;
    const withoutBilling = await Edition.withoutBilling();
    if (role !== null && !(await workspace.canGrant(user, Workspace.permissionsFor(WorkspaceRole.Viewer, role), withoutBilling))) {
        throw ValidationException.withMessages({ permissions: 'This role has access you don’t, so you can’t change it.' });
    }
    const permissions = (data.permissions as string[]).map((p) => WorkspacePermission.from(p));
    if (!(await workspace.canGrant(user, permissions, withoutBilling))) {
        throw ValidationException.withMessages({ permissions: 'You can’t give a role more access than your own.' });
    }

    return {
        name: String(data.name).trim(),
        description: (data.description as string | null | undefined) ?? null,
        permissions: [...new Set(data.permissions as string[])],
    };
}
