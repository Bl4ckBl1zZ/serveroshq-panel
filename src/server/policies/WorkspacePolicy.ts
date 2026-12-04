/**
 * App\Policies\WorkspacePolicy.
 *
 *   await Gate.authorize('manageBilling', workspace);
 *   middleware `can:view,workspace`
 */
import type { Model } from '@/server/orm/Model';
import type { Policy } from '@/server/auth/gate';
import { allows, hasMember, roleOf } from './workspaceAccess';

type M = Model & Record<string, unknown>;

export const WorkspacePolicy: Policy = {
    view: (user: M, workspace: M) => hasMember(workspace, user),
    manageBilling: (user: M, workspace: M) => allows(workspace, user, 'manage-billing'),
    manageSettings: (user: M, workspace: M) => allows(workspace, user, 'manage-settings'),
    manageMembers: (user: M, workspace: M) => allows(workspace, user, 'manage-members'),
    manageMachines: (user: M, workspace: M) => allows(workspace, user, 'manage-machines'),
    delete: async (user: M, workspace: M) => (await roleOf(workspace, user)) === 'owner',
};
