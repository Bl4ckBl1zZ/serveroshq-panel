/**
 * App\Http\Requests\InviteMemberRequest (app/Http/Requests/InviteMemberRequest.php):
 * inviting someone by email with a role.
 *
 *   await InviteMemberRequest.resolve(req);
 *   chosenRole(req), await chosenCustomRole(req)
 */
import { sql } from 'kysely';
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

export const InviteMemberRequest = formRequest({
    authorize: (req) => Gate.forUser(req.user<User>()).allows('manageMembers', workspaceOf(req)),
    prepare: (req) => {
        const email = req.input('email');
        if (typeof email === 'string') {
            req.merge({ email: email.trim().toLowerCase() });
        }
    },
    rules: () => ({
        email: ['required', 'string', 'email', 'max:255'],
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

            if (WorkspaceRole.isStaffRole(chosenRole(req)) && !workspace.hasStaffRoles()) {
                validator.errors().add('role', 'Member and Viewer roles aren’t included in this workspace’s plan. Invite them as an Admin, or upgrade.');
            } else if (
                !(await workspace.canGrant(req.user<User>()!, Workspace.permissionsFor(chosenRole(req), await chosenCustomRole(req)), await Edition.withoutBilling()))
            ) {
                validator.errors().add('role', 'You can’t give a role with more access than your own.');
            }

            if (await workspace.members().whereRaw(sql`lower(users.email) = ${String(req.input('email'))}`).exists()) {
                validator.errors().add('email', 'They’re already in this workspace.');
            }
        },
    ],
});
