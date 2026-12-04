/**
 * App\Http\Controllers\WorkspaceIndexController (app/Http/Controllers/WorkspaceIndexController.php).
 *
 *   __invoke  GET  workspaces  workspaces.index  (workspaces/Index: your workspaces, with counts and your role)
 */
import { WorkspaceRole } from '@/server/enums/WorkspaceRole';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { inertia } from '../inertia';
import { route } from '../router';
import type { Handler } from '../types';

export const __invoke: Handler = async (req) => {
    const user = req.user<User>()!;
    const rows = (await user.workspaces().withCount('machines', 'members').orderBy('name').get()) as (Workspace & {
        machines_count: number;
        members_count: number;
    })[];

    const workspaces = [];
    for (const workspace of rows) {
        const role = await workspace.roleOf(user);
        workspaces.push({
            ...(await workspace.toPageProps()),
            url: workspace.url(),
            switchUrl: route('workspace.switch', { workspace: workspace.slug }),
            role: role === null ? null : WorkspaceRole.label(role),
            machineCount: Number(workspace.machines_count),
            memberCount: Number(workspace.members_count),
        });
    }

    return inertia('workspaces/Index', { workspaces });
};
