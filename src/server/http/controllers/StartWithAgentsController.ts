/**
 * App\Http\Controllers\StartWithAgentsController: "Start with Agents", for people who came for
 * agents, not server management. Signing up (or in) lands them on Agents, skipping connect a
 * machine; the welcome flow is still there if they open Servers later.
 *
 *   __invoke  GET  start/agents  start.agents
 */
import { config } from '@/server/laravel/config';
import { redirect, toRoute } from '../redirect';
import { abortUnless } from '../responses';
import { route } from '../router';
import type { Handler } from '../types';

export const __invoke: Handler = async (req) => {
    abortUnless(Boolean(config('serveros.agents')), 404);
    const to = route('dashboard', { to: '/agents' });

    if (req.user() !== null && req.user() !== undefined) {
        return redirect(to);
    }
    req.session().put('url.intended', to);

    return toRoute('register');
};
