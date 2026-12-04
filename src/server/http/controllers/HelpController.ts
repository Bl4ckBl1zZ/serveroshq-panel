/**
 * App\Http\Controllers\HelpController (app/Http/Controllers/HelpController.php).
 *
 *   __invoke  GET  {workspace}/help  workspace.help  (workspace/Help)
 */
import type { Workspace } from '@/server/models/Workspace';
import { extensions } from '@/server/support/Extensions/Extensions';
import { inertia } from '../inertia';
import type { Handler } from '../types';

export const __invoke: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');

    return inertia('workspace/Help', {
        workspace: await workspace.toPageProps(),
        ...(await extensions().pagePropsFor('workspace/Help', req, workspace)),
    });
};
