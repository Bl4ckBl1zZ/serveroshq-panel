/**
 * App\Http\Middleware\SendToInstaller: until a self-hosted install is set up, every page goes to
 * the installer (/up, the TLS check and the panel's CA excepted), and the installer's own requests are prepared
 * to run without a database.
 */
import { Edition } from '@/server/support/Edition';
import { Installer } from '@/server/support/Install/Installer';
import { redirect } from '../../redirect';
import { json, response } from '../../responses';
import type { Middleware } from '../../types';

const e = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#039;');

function problem(message: string): string {
    return (
        '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Set up ServerOS</title>' +
        '<body style="font:15px/1.5 system-ui,sans-serif;max-width:560px;margin:15vh auto;padding:0 16px;color:#1a1a1a">' +
        '<h1 style="font-size:20px;font-weight:600">ServerOS can’t start its installer yet</h1>' +
        '<p>' +
        e(message) +
        '</p></body>'
    );
}

export const sendToInstaller: Middleware = async (req, next) => {
    if (!Edition.selfHosted() || req.is('up', 'api/internal/tls-check', 'panel-ca.crt')) return next(req);

    const installer = Installer.make();
    if (await installer.isSetUp()) return next(req);

    try {
        installer.prepare(req);
    } catch (error) {
        return response(problem(error instanceof Error ? error.message : String(error)), 503, { 'content-type': 'text/html; charset=utf-8' });
    }

    if (req.is('install', 'install/*')) return next(req);

    if (req.isMethod('GET') && !req.expectsJson()) return redirect('/install');

    return json({ message: 'ServerOS isn’t set up yet. Open /install in a browser to set it up.' }, 503);
};
