/**
 * App\Http\Controllers\PanelHealthController (app/Http/Controllers/PanelHealthController.php):
 * whether the panel can serve a page, for the restarting screen to ask while a
 * machine restarts. Laravel's own /up can't do it: on the panel's address a
 * workspace slug of "up" is valid, so the workspace route answers it. This one
 * answers on any host with no session and no sign-in, and touches the database
 * once, so "OK" means the panel is back and not just its web server.
 *
 * The path starts with an underscore on purpose: workspace slugs and a status
 * page's path on a custom domain both start with a letter or a number, so
 * nothing anyone saved can sit on it. ResolveCustomDomain lets it through
 * untouched on every host.
 *
 *   __invoke  GET  _health  panel.health
 */
import { sql } from 'kysely';
import { db } from '@/server/db';
import { json } from '../responses';
import type { Handler } from '../types';

export const PANEL_HEALTH_PATH = '/_health';

export const __invoke: Handler = async () => {
    let ok = true;
    try {
        await sql`select 1`.execute(db());
    } catch {
        ok = false;
    }
    const response = json({ ok }, ok ? 200 : 503);
    // ->header('Cache-Control', 'no-store'); Symfony's header bag adds `private` when neither public nor private is set.
    response.headers.set('Cache-Control', 'no-store, private');
    return response;
};
