/**
 * App\Http\Controllers\PanelVersionController (app/Http/Controllers/PanelVersionController.php):
 * which build is live, so an open dashboard can tell it should reload.
 *
 *   __invoke  GET  {workspace}/panel-version  workspace.panel-version
 */
import { version } from '../middleware/app/HandleInertiaRequests';
import { json } from '../responses';
import type { Handler } from '../types';

export const __invoke: Handler = (req) => {
    const response = json({ version: version(req) });
    // ->header('Cache-Control', 'no-store'); Symfony's header bag adds `private` when neither public nor private is set.
    response.headers.set('Cache-Control', 'no-store, private');
    return response;
};
