/**
 * App\Http\Controllers\SupportBundleController (app/Http/Controllers/SupportBundleController.php).
 *
 *   __invoke  GET  {workspace}/settings/support-bundle  workspace.support-bundle  (a zip download)
 */
import fs from 'node:fs';
import { now } from '@/server/laravel/clock';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Edition } from '@/server/support/Edition';
import { Redactor } from '@/server/support/SupportBundle/Redactor';
import { SupportBundle } from '@/server/support/SupportBundle/SupportBundle';
import { abortUnless, download } from '../responses';
import type { Handler } from '../types';

export const __invoke: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    abortUnless(await Edition.installAdmin(req.user<User>(), workspace), 404);

    const file = await new SupportBundle(Redactor.fromConfig()).zip();
    let contents: Buffer;
    try {
        contents = fs.readFileSync(file);
    } finally {
        // ->deleteFileAfterSend()
        fs.rmSync(file, { force: true });
    }

    return download(new Uint8Array(contents), 'serveros-support-' + now().format('Y-m-d-His') + '.zip', {
        'content-type': 'application/zip',
        'cache-control': 'no-store',
    });
};
