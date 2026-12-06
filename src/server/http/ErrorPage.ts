/**
 * App\Support\ErrorPage (bootstrap/app.php `$exceptions->respond(...)`): exception
 * responses with 403, 404, 419, 429, 500 or 503 become the Inertia page
 * `errors/Error` in the visitor's language, unless an extension rendered the
 * error itself, the request wants JSON, is an api/ or scim/ call, or it's a 5xx
 * with app.debug on.
 *
 * Also bootstrap/app.php's api/v1 renderer: HTTP errors under api/v1 answer
 * `{error: {type, message}}`.
 *
 * On a package site's hosts (the app domain, docs., feedback.) the page takes the site's root
 * view (`Extensions::marketingSite()->rootView`), which the root layout draws when the package
 * registered one (`rootViews` in `@/ui/packageRegistry`).
 */
import { setScoped } from '@/server/context';
import { config } from '@/server/laravel/config';
import { Workspace } from '@/server/models/Workspace';
import { Dashboard } from '@/server/support/Workspaces/Dashboard';
import { inertia, shareInertia } from './inertia';
import { sharedProps } from './shared';
import { localeFor } from './middleware/app/SetLocale';
import { ROOT_VIEW_ATTRIBUTE } from './middleware/app/HandleInertiaRequests';
import { Extensions, extensions } from '@/server/support/Extensions/Extensions';
import type { Request } from './Request';
import { HttpException, JsonResponse, type HttpResponse } from './responses';
import { route } from './router';

const STATUSES = [403, 404, 419, 429, 500, 503];

/** ErrorPage::onSite: the app domain and its docs. and feedback. hosts. */
function onSite(req: Request): boolean {
    const domain = String(config('app.domain') ?? '');
    return [domain, `docs.${domain}`, `feedback.${domain}`].includes(req.getHost());
}

/** bootstrap/app.php: the api/v1 HttpException renderer (null for other requests). */
export function renderApiV1Exception(req: Request, error: unknown): HttpResponse | null {
    if (!(error instanceof HttpException) || !req.is('api/v1', 'api/v1/*')) return null;
    const path = req.path();
    let type = 'error';
    let message = error.message || 'That didn’t work.';
    if (error.status === 404) {
        type = 'not_found';
        message = `There’s no ${req.method} /${path} route. GET /api/v1/openapi.json lists them all.`;
    } else if (error.status === 405) {
        type = 'method_not_allowed';
        message = `${req.method} isn’t allowed on /${path}. Allowed: ${error.headers.Allow ?? error.headers.allow ?? ''}.`;
    }
    return new JsonResponse({ error: { type, message } }, error.status, error.headers);
}

/** ErrorPage::respond($response, $request). */
export async function errorPageRespond(req: Request, res: HttpResponse): Promise<HttpResponse> {
    const status = res.status;
    if (
        !STATUSES.includes(status) ||
        req.attributes.get(Extensions.RENDERED) === true ||
        req.expectsJson() ||
        req.is('api/*', 'scim/*') ||
        (status >= 500 && config('app.debug'))
    ) {
        return res;
    }

    try {
        setScoped('locale', localeFor(req));
        const site = extensions().marketingSite();
        if (site !== null && onSite(req)) req.attributes.set(ROOT_VIEW_ATTRIBUTE, site.rootView);
        // Laravel's page carries HandleInertiaRequests' shared props even when no route matched.
        if (!req.attributes.has('inertia.shared')) shareInertia(req, await sharedProps(req));
        const props = {
            status,
            home: await home(req),
            site: String(config('app.url') ?? '').replace(/\/+$/, '') + '/',
            support: String(config('mail.support.address') ?? ''),
        };
        const page = await inertia('errors/Error', props).toResponse(req);
        // A new response, as in PHP: the error response's own headers are not carried over.
        page.status = status;
        withReadableFallback(page, status, props.home);
        return page;
    } catch {
        return res;
    }
}

const REASONS: Record<number, string> = {
    403: 'Forbidden',
    404: 'Not Found',
    419: 'Page Expired',
    429: 'Too Many Requests',
    500: 'Server Error',
    503: 'Service Unavailable',
};

/**
 * The dispatcher's HTML shell has no scripts to mount `errors/Error` (page navigations
 * render through the App Router instead), so a browser that lands here (a form POST, an
 * unknown URL) gets the status and the home link as plain HTML next to the page data.
 */
function withReadableFallback(res: HttpResponse, status: number, home: { href: string; label: string }): void {
    if (typeof res.body !== 'string' || !res.body.includes('</body>')) return;
    const esc = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
    const fallback = `<main><h1>${status} ${esc(REASONS[status] ?? '')}</h1><p><a href="${esc(home.href)}">${esc(home.label)}</a></p></main>`;
    res.body = res.body.replace('</body>', `${fallback}</body>`);
}

async function home(req: Request): Promise<{ href: string; label: string }> {
    const site = String(config('app.url') ?? '').replace(/\/+$/, '') + '/';
    const domain = String(config('app.domain') ?? '');
    const host = req.getHost();

    if (host === `docs.${domain}`) return { href: '/', label: 'Back to the docs' };

    if (Dashboard.on(host) && req.user() !== null) {
        const slug = req.pathInfo().replace(/^\/+/, '').split('/', 1)[0];
        const exists = slug !== '' && (await Workspace.query().where('slug', slug).exists());
        return { href: exists ? `/${slug}` : route('dashboard', {}, false), label: 'Back to dashboard' };
    }
    if (req.attributes.has('custom_domain') && req.user() !== null) return { href: '/', label: 'Back to dashboard' };

    return { href: site, label: 'Go to the homepage' };
}
