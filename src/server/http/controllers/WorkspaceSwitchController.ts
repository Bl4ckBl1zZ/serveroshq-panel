/**
 * App\Http\Controllers\WorkspaceSwitchController (app/Http/Controllers/WorkspaceSwitchController.php).
 *
 *   __invoke  GET  {workspace}/switch  workspace.switch  (to the workspace, with a toast)
 */
import type { Workspace } from '@/server/models/Workspace';
import { Inertia } from '../inertia';
import { redirect } from '../redirect';
import type { Handler } from '../types';

export const __invoke: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    Inertia.flash('toast', { type: 'success', message: `Switched to ${workspace.name}` });

    return redirect().to(workspace.url());
};
