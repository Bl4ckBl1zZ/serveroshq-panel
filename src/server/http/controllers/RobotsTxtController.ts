/**
 * App\Http\Controllers\RobotsTxtController (app/Http/Controllers/RobotsTxtController.php).
 *
 *   __invoke  GET  robots.txt  robots
 */
import { response } from '../responses';
import type { Handler } from '../types';

export const __invoke: Handler = () =>
    response(
        "# A ServerOS panel: everything here is behind a sign-in, and status\n# pages are shared by their links, so there's nothing to index.\nUser-agent: *\nDisallow: /\n",
        200,
        {
            'Content-Type': 'text/plain; charset=UTF-8',
            'Cache-Control': 'public, max-age=3600',
        },
    );
