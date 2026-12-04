/**
 * App\Http\Controllers\CommunityLicenseController (app/Http/Controllers/CommunityLicenseController.php).
 *
 *   __invoke  GET  {workspace}/settings/license  workspace.settings.license  (workspace/settings/CommunityLicense)
 */
import { config } from '@/server/laravel/config';
import type { Workspace } from '@/server/models/Workspace';
import { CommunityLicense } from '@/server/support/Licensing/CommunityLicense';
import { inertia } from '../inertia';
import { abortUnless } from '../responses';
import type { Handler } from '../types';

export const __invoke: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    abortUnless(CommunityLicense.shown(), 404);

    return inertia('workspace/settings/CommunityLicense', {
        workspace: await workspace.toPageProps(),
        paidFeatures: CommunityLicense.paidFeatures(),
        image: `${CommunityLicense.OFFICIAL_IMAGE}:latest`,
        docker: Boolean(config('serveros.install.docker')),
    });
};
