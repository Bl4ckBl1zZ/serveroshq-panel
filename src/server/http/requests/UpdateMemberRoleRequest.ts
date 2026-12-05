/**
 * App\Http\Requests\UpdateMemberRoleRequest (app/Http/Requests/UpdateMemberRoleRequest.php):
 * changing a member's role on the members page.
 *
 *   await UpdateMemberRoleRequest.resolve(req);
 *   chosenRole(req), await chosenCustomRole(req)
 */
import { Gate } from '@/server/auth/gate';
import { WorkspaceRole } from '@/server/enums/WorkspaceRole';
import type { User } from '@/server/models/User';
import { Workspace } from '@/server/models/Workspace';
import type { WorkspaceCustomRole } from '@/server/models/WorkspaceCustomRole';
import { Edition } from '@/server/support/Edition';
import { formRequest } from '../FormRequest';
import type { Request } from '../Request';

const workspaceOf = (req: Request) => req.routeParameter<Workspace>('workspace');
const roleInput = (req: Request) => req.string('role').toString();

export function chosenRole(req: Request): WorkspaceRole {
    const value = roleInput(req);
    return value.startsWith('custom:') ? WorkspaceRole.Viewer : WorkspaceRole.from(value);
}

export async function chosenCustomRole(req: Request): Promise<WorkspaceCustomRole | null> {
    const value = roleInput(req);
    return value.startsWith('custom:') ? ((await workspaceOf(req).customRoles().find(parseInt(value.slice(7), 10) || 0)) as WorkspaceCustomRole | null) : null;
}

export const UpdateMemberRoleRequest = formRequest({
    authorize: (req) => Gate.forUser(req.user<User>()).allows('manageMembers', workspaceOf(req)),
    rules: () => ({
        role: [
            'required',
            'string',
            (_attribute: string, value: unknown, fail: (message: string) => void) => {
                const fixed: string[] = WorkspaceRole.assignable();
                if (!fixed.includes(value as string) && !/^custom:\d+$/.test(String(value))) {
                    fail('Pick a role.');
                }
            },
        ],
    }),
    after: (req) => [
        async (validator) => {
            if (validator.errors().isNotEmpty()) return;

            const workspace = workspaceOf(req);
            const user = req.user<User>()!;

            if (roleInput(req).startsWith('custom:')) {
                if (!workspace.hasCustomRoles()) {
                    validator.errors().add('role', Edition.selfHosted() ? 'Custom roles need a ServerOS license.' : 'Custom roles aren’t included in this workspace’s plan.');
                    return;
                }
                if ((await chosenCustomRole(req)) === null) {
                    validator.errors().add('role', 'That role no longer exists.');
                    return;
                }
            }
            const member = req.routeParameter<User>('member');
            const withoutBilling = await Edition.withoutBilling();

            if ((await workspace.roleOf(member)) === WorkspaceRole.Owner) {
                validator.errors().add('role', 'The owner’s role can’t be changed.');
            } else if (member.is(user)) {
                validator.errors().add('role', 'You can’t change your own role.');
            } else if (WorkspaceRole.isStaffRole(chosenRole(req)) && !workspace.hasStaffRoles()) {
                validator.errors().add('role', 'Member and Viewer roles aren’t included in this workspace’s plan.');
            } else if (!(await workspace.canGrant(user, await workspace.permissionsOf(member), withoutBilling))) {
                validator.errors().add('role', 'They have access you don’t, so you can’t change their role.');
            } else if (!(await workspace.canGrant(user, Workspace.permissionsFor(chosenRole(req), await chosenCustomRole(req)), withoutBilling))) {
                validator.errors().add('role', 'You can’t give a role with more access than your own.');
            }
        },
    ],
});
