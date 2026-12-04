/**
 * Next.js proxy (Next 16's middleware): routes each request either to the App
 * Router page (browser page navigations) or to the kernel's route handler at
 * /dispatch/<path> (everything else: forms, JSON, Inertia visits, partial
 * reloads, downloads).
 *
 * Page navigations run the kernel here (src/server/http/pageRender.ts), so the
 * browser gets the kernel's cookies, headers and status; the page itself is
 * handed to the App Router render, which only draws it. A navigation to a URL
 * no route matches renders the `errors/Error` page the same way.
 * See src/server/http/entry.ts for the headers it forwards.
 */
import { NextResponse, type NextRequest } from 'next/server';
import type { HttpResponse } from '@/server/http/responses';
import { server, type ServerRuntime } from '@/serverRuntime';
import { dispatchTarget } from '@/dispatchTarget';

/** Next's flight-request marker; it is not part of the Laravel URL. */
function withoutRscParam(url: string): string {
    const u = new URL(url);
    if (!u.searchParams.has('_rsc')) return url;
    u.searchParams.delete('_rsc');
    return u.toString();
}

export async function proxy(request: NextRequest) {
    const s = await server();
    const {
        classify,
        clientIp,
        DISPATCH_PREFIX,
        ensureSessionCookie,
        INTERNAL_HEADERS,
        IP_HEADER,
        isBrowserNavigation,
        originalUrl,
        PAGE_HEADER,
        Request: KernelRequest,
        routedUrl,
        runPage,
        setCookieHeaders,
        SIGNATURE_HEADER,
        signForwarded,
        stashPage,
        URL_HEADER,
        withCookie,
    } = s;
    s.loadEnvFiles();
    const headers = new Headers(request.headers);
    for (const h of [...INTERNAL_HEADERS, PAGE_HEADER]) headers.delete(h);
    const url = originalUrl(request.url, request.headers);
    const ip = clientIp(request.headers);

    // A file in public/ (also one written while the panel runs, like a daemon release, and uploads
    // behind storage:link's public/storage), as Caddy's file server served it ahead of Laravel.
    // Next itself only serves public/ as it was at build time; the route handler reads it from disk.
    if (s.publicFile(request.method, request.nextUrl.pathname)) {
        return NextResponse.rewrite(dispatchTarget(request.url, s.PUBLIC_FILE_PREFIX));
    }

    // ResolveCustomDomain rewrites a workspace's own domain before routing: choose by the route it becomes.
    const routed = request.method === 'GET' ? await routedUrl(request.method, url) : url;
    const kind = classify(request.method, routed, request.headers);
    // Inertia visits, XHR, forms and API calls go to the route handler; a browser loading any URL
    // (a page, a download, a JSON route, a URL no route matches) runs the kernel here.
    if (kind === 'dispatch' && !isBrowserNavigation(request.method, request.headers)) {
        headers.set(URL_HEADER, url);
        headers.set(IP_HEADER, ip);
        headers.set(SIGNATURE_HEADER, signForwarded(url, ip));
        return NextResponse.rewrite(dispatchTarget(request.url, DISPATCH_PREFIX), { request: { headers } });
    }

    // A page navigation. Make sure the session cookie exists first, so the
    // kernel run below and the render share one session.
    const pageUrl = withoutRscParam(url);
    headers.set(URL_HEADER, pageUrl);
    headers.set(IP_HEADER, ip);
    headers.set(SIGNATURE_HEADER, signForwarded(pageUrl, ip));
    const session = ensureSessionCookie(request.headers.get('cookie'));
    if (session.created) headers.set('cookie', withCookie(request.headers.get('cookie'), session.name, session.value));

    // Router prefetches only want the shell; don't run controllers for them.
    if (request.headers.get('next-router-prefetch')) {
        const res = NextResponse.next({ request: { headers } });
        if (session.created) res.headers.append('set-cookie', sessionCookie(s, session.value, pageUrl));
        return res;
    }

    const kernelRequest = new KernelRequest(pageUrl, { method: 'GET', headers, ip });
    const result = await runPage(kernelRequest);
    const secure = kernelRequest.secure();

    if (result.kind === 'response') {
        return fromKernel(s, result.response, secure, pageUrl);
    }

    const { outcome } = result;
    headers.set(PAGE_HEADER, stashPage(outcome));
    const response = NextResponse.next({ request: { headers }, status: outcome.status });
    copyKernelHeaders(outcome.response, response.headers);
    for (const cookie of setCookieHeaders(outcome.response, secure)) response.headers.append('set-cookie', cookie);
    return response;
}

function sessionCookie({ sessionConfig, config: appConfig, Dashboard, serializeCookie }: ServerRuntime, value: string, url: string): string {
    const cfg = sessionConfig();
    // ResolveCustomDomain sets session.domain to null on a workspace's own domain: a host
    // outside APP_DOMAIN gets a host-only cookie (a browser would drop one for our domain).
    const host = new URL(url).hostname.toLowerCase();
    const ours = String(appConfig('app.domain') ?? '').toLowerCase();
    const custom = ours !== '' && host !== ours && !host.endsWith('.' + ours) && host !== Dashboard.host();
    return serializeCookie({
        name: cfg.cookie,
        value,
        path: cfg.path,
        domain: custom ? null : cfg.domain,
        minutes: cfg.expire_on_close ? 0 : cfg.lifetime,
        httpOnly: cfg.http_only,
        secure: cfg.secure ?? url.startsWith('https://'),
        sameSite: cfg.same_site ?? 'lax',
    });
}

/** Response headers the kernel set (security headers, Vary...), minus body framing. */
function copyKernelHeaders(res: HttpResponse, target: Headers): void {
    for (const [k, v] of res.headers) {
        if (['content-type', 'content-length', 'transfer-encoding', 'set-cookie'].includes(k.toLowerCase())) continue;
        target.set(k, v);
    }
}

/**
 * A kernel answer that isn't a page (redirect, download, error text) goes out as is.
 * A relative Location (Symfony's RedirectResponse keeps `/acme/monitors` as given) is made
 * absolute against the request: Next's middleware adapter parses it with no base and
 * would throw "Invalid URL". The browser lands on the same page either way.
 */
function fromKernel({ setCookieHeaders }: ServerRuntime, res: HttpResponse, secure: boolean, requestUrl: string): Response {
    const headers = new Headers(res.headers);
    for (const cookie of setCookieHeaders(res, secure)) headers.append('set-cookie', cookie);
    const absolute = (location: string) => new URL(location, requestUrl).toString();
    const redirect = headers.get('location');
    if (redirect) headers.set('location', absolute(redirect));
    const location = res.headers.get('x-inertia-location');
    if (location && !res.headers.has('location')) {
        headers.set('location', absolute(location));
        return new NextResponse(null, { status: 302, headers });
    }
    const body = [204, 304].includes(res.status) || (res.status >= 300 && res.status < 400) ? null : res.body;
    return new NextResponse(body, { status: res.status, headers });
}

export const config = {
    // Everything but Next's own assets.
    matcher: ['/((?!_next/static|_next/image|_next/webpack-hmr).*)'],
};
