/**
 * App\Http\Middleware\ResolveCustomDomain (global): a request to a workspace's own
 * domain is served as the dashboard (or status page) route it stands for, with the
 * custom host kept in `custom_domain` so RestoreCustomDomain can put it back.
 *
 * It also loads the custom domain map for the request first, so the sync readers
 * (Workspace.host()/url(), route()) see it.
 */
import { config, setRequestConfig } from '@/server/laravel/config';
import { CustomDomains, STATUS } from '@/server/support/Domains/CustomDomains';
import { Dashboard } from '@/server/support/Workspaces/Dashboard';
import { runScoped } from '@/server/context';
import { bootHttp } from '../../boot';
import { PANEL_HEALTH_PATH } from '../../controllers/PanelHealthController';
import { Request } from '../../Request';
import { HttpException, HttpResponse } from '../../responses';
import { dashboardRoutes, rewriteRequest, workspaceAt } from '../../workspaceRoutes';
import type { Middleware } from '../../types';

export const resolveCustomDomain: Middleware = async (req, next) => {
    // The restarting screen's health probe: the same answer on every host, not a page of a status
    // page or of the dashboard. Before the domain map, which needs the database it reports on.
    if (['GET', 'HEAD'].includes(req.method) && req.pathInfo() === PANEL_HEALTH_PATH) return next(req);

    await CustomDomains.preload();
    const host = req.host().toLowerCase();
    const target = await CustomDomains.resolve(host);
    if (target === null) return next(req);

    req.attributes.set('custom_domain', host);
    req.attributes.set('custom_workspace', target.workspace);
    req.attributes.set('custom_uri', req.url.pathname + req.url.search);
    setRequestConfig({ 'session.domain': null });

    const path = req.pathInfo();
    const statusPath = '/status/' + (target.page ?? '');
    const onStatus = target.purpose === STATUS || (target.path !== null && (path === '/' + target.path || path.startsWith('/' + target.path + '/')));
    const appDomain = String(config('app.domain') ?? '');

    if (target.page !== null && onStatus && path !== statusPath && !path.startsWith(statusPath + '/')) {
        const rest = target.purpose === STATUS ? path : path.slice(('/' + target.path).length);
        req.attributes.set('status_base', target.purpose === STATUS ? '' : '/' + target.path);
        req.attributes.set('status_page', target.page);
        rewriteRequest(req, appDomain, statusPath + (rest === '' || rest === '/' ? '' : rest));
    } else if (target.purpose === STATUS || path.startsWith('/status/')) {
        rewriteRequest(req, appDomain);
    } else if (dashboardRoutes(req.method, target.slug, path)) {
        rewriteRequest(req, Dashboard.host(), '/' + target.slug + (path === '/' ? '' : path));
    } else {
        const at = workspaceAt(req.method, path);
        if (at !== null && at !== target.slug) throw new HttpException(404);
        rewriteRequest(req, Dashboard.host());
    }

    return next(req);
};

/**
 * For the proxy's page-or-dispatch choice (classify()): the URL the kernel will route
 * `url` as once this middleware has run (a workspace's own domain or a status host
 * becomes the dashboard or status route). Runs in its own scope; the original URL
 * when nothing is rewritten or the domain answers 404.
 */
export async function routedUrl(method: string, url: string): Promise<string> {
    // The restarting screen's probe is never rewritten, and must not wait on the domain map.
    const { hostname, pathname } = new URL(url);
    if (pathname === PANEL_HEALTH_PATH) return url;
    // Our own hosts (but the status host) never change: skip the boot and the domain map.
    const host = hostname.toLowerCase();
    const domain = String(config('app.domain') ?? '');
    const statusPage = config<unknown>('serveros.status_page');
    const statusHost = typeof statusPage === 'string' && statusPage !== '' && host === `status.${domain}`;
    if (!statusHost && (host === '' || host === Dashboard.host() || host === domain || host.endsWith('.' + domain))) return url;
    try {
        await bootHttp();
        return await runScoped(async () => {
            const req = new Request(url, { method });
            if ((await CustomDomains.resolve(req.host())) === null) return url;
            let routed = url;
            await resolveCustomDomain(req, async (r) => {
                routed = r.url.toString();
                return new HttpResponse();
            });
            return routed;
        });
    } catch {
        return url;
    }
}
