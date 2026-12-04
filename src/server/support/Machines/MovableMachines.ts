/**
 * App\Support\Machines\MovableMachines (app/Support/Machines/MovableMachines.php): the machines
 * someone may move out of their workspaces into a new one. Only an owner, who has met the
 * workspace's two-factor, Google and SSO requirements, may.
 */
import { Gate } from '@/server/auth/gate';
import type { Request } from '@/server/http/Request';
import { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { GoogleTeamAccess } from '@/server/support/Auth/GoogleTeamAccess';

export const MovableMachines = {
    phpClass: 'App\\Support\\Machines\\MovableMachines',

    async for(user: User, req: Request): Promise<Machine[]> {
        const ids: number[] = [];
        for (const workspace of (await user.workspaces().get()) as Workspace[]) {
            if (await MovableMachines.canMoveOut(workspace, user, req)) ids.push(workspace.id);
        }

        return (await Machine.query()
            .whereIn('workspace_id', ids)
            .with({ workspace: (q) => q.select('id', 'name', 'slug') })
            .orderBy('workspace_id')
            .orderBy('name')
            .get()) as Machine[];
    },

    async canMoveOut(workspace: Workspace, user: User, req: Request): Promise<boolean> {
        const session = req.hasSession() ? req.session() : null;
        const via = session?.get<unknown>(GoogleTeamAccess.VIA, null);
        const hd = session?.get<unknown>(GoogleTeamAccess.HD, null);

        return (
            (await Gate.forUser(user).allows('delete', workspace)) &&
            (await workspace.satisfiesTwoFactor(user, req)) &&
            (await workspace.satisfiesGoogleSignIn(user, typeof via === 'string' ? via : null, typeof hd === 'string' ? hd : null)) &&
            (!workspace.require_sso || workspace.owner_id === user.id)
        );
    },
};
