/**
 * App\Http\Controllers\DashboardRedirectController (`dashboard`): sends the signed-in
 * person to their first workspace, making one when they have none. `?to=/path` (a
 * plain local path) is kept.
 */
import { createWorkspace } from '@/server/actions/Workspaces/CreateWorkspace';
import { Inertia } from '@/server/http/inertia';
import type { Handler } from '@/server/http/types';
import type { User } from '@/server/models/User';

export const __invoke: Handler = async (req) => {
    const user = req.user<User>()!;

    const workspace = (await user.defaultWorkspace()) ?? (await createWorkspace().create(user));

    const to = req.queryParam<unknown>('to', null);
    const path = typeof to === 'string' && /^\/(?!\/)[\w\-./?=&%]*$/.test(to) ? to : '';

    return Inertia.location(workspace.url().replace(/\/+$/, '') + path);
};
