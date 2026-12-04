/**
 * Illuminate\Routing\RedirectController: Route::redirect / Route::permanentRedirect
 * (`settings` -> `/settings/profile`). The destination's `{parameters}` are filled
 * from the route's own, and the target stays relative like PHP's
 * `$url->toRoute($route, $parameters, false)`.
 */
import { RedirectResponse } from '../../../../responses';
import type { Handler } from '../../../../types';

export const __invoke: Handler = (req) => {
    const route = req.route!;
    const status = Number(route.def.defaults.status ?? 302);
    const destination = String(route.def.defaults.destination ?? '');
    const parameters: Record<string, string> = { ...route.parameters };

    let url = destination.replace(/\{(\w+)\??\}/g, (_m, name: string) => (parameters[name] !== undefined ? encodeURIComponent(parameters[name]).replace(/%2F/g, '/') : ''));
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) {
        url = '/' + url.replace(/^\/+/, '').replace(/\/+$/, '');
        if (!destination.startsWith('/') && url.startsWith('/')) url = url.slice(1);
    }

    return new RedirectResponse(url, status);
};
