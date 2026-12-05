/**
 * App\Http\Controllers\PanelInstallScriptController (upstream 6d78ba3): the script that
 * installs the panel itself on a server (docker/self-hosted/install.sh), at a short address:
 *
 *   curl -fsSL https://serveros.com/panel.sh | sudo bash
 *
 * /install.sh is the other one: it connects a machine to this panel.
 */
import { readFileSync } from 'node:fs';
import { basePath } from '@/server/laravel/paths';
import { HttpException, response } from '../responses';
import type { Handler } from '../types';

export const __invoke: Handler = async () => {
    let script: string;
    try {
        script = readFileSync(basePath('docker/self-hosted/install.sh'), 'utf8');
    } catch {
        throw new HttpException(404);
    }

    return response(script, 200, {
        'Content-Type': 'text/plain; charset=UTF-8',
        'Cache-Control': 'public, max-age=300',
        'X-Content-Type-Options': 'nosniff',
    });
};
