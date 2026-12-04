/**
 * requirePage(): the App Router side of a page GET.
 *
 *   export default async function Page() {
 *       const { page, csrfToken } = await requirePage();
 *       return <PageRenderer page={page} csrfToken={csrfToken} />;
 *   }
 *
 * Normally the proxy already ran the kernel for this navigation (pageRender.ts)
 * and set its cookies, headers and status on the response; requirePage() takes
 * that page. Without a parked page (no proxy run, e.g. a router prefetch) it runs
 * the kernel here: a redirect becomes next/navigation redirect(), an Inertia page
 * (errors/Error included) is returned, anything else throws PageResponseError.
 * In that fallback, cookies the kernel sets can't be sent (a server component
 * can't set them) and the status is always 200.
 *
 * The result is memoised per request (React cache), so the root layout and the
 * page share one kernel run.
 */
import { cache } from 'react';
import { headers as nextHeaders } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import type { InertiaPage } from '@/server/http/inertia';
import type { PageOutcome } from '@/server/http/pageRender';
import type { Request } from '@/server/http/Request';
import type { HttpResponse } from '@/server/http/responses';
import { server } from '@/serverRuntime';

export class PageResponseError extends Error {
    constructor(
        readonly status: number,
        message: string,
    ) {
        super(message);
        this.name = 'PageResponseError';
    }
}

export interface PageResult<U = unknown, W = unknown> {
    page: InertiaPage;
    /** The HTTP status of the page (200, or the errors/Error status). */
    status: number;
    user: U | null;
    workspace?: W;
    /** The shared props (HandleInertiaRequests), as resolved into the page. */
    shared: Record<string, unknown>;
    /** The session's CSRF token (forms/fetch send it as X-CSRF-TOKEN). */
    csrfToken: string | null;
    /** The kernel response (headers, status) for callers that want more. */
    response: HttpResponse;
}

export interface RequirePageOptions {
    /** Override the URL (defaults to the proxy's forwarded original URL). */
    url?: string;
}

/** Build the kernel request for this render from next/headers. */
async function currentRequest(opts: RequirePageOptions): Promise<Request> {
    const { forwarded, PAGE_HEADER, Request } = await server();
    const h = new Headers(await nextHeaders());
    const trusted = forwarded(h);
    const host = h.get('host') ?? 'localhost';
    const proto = (h.get('x-forwarded-proto') ?? 'http').split(',')[0].trim();
    const url = opts.url ?? trusted?.url ?? `${proto}://${host}/`;
    h.delete(PAGE_HEADER);
    return new Request(url, { method: 'GET', headers: h, ip: trusted?.ip });
}

function toResult<U, W>(outcome: PageOutcome): PageResult<U, W> {
    return { ...outcome, user: outcome.user as U | null, workspace: outcome.workspace as W | undefined };
}

const parkedPage = cache(async (): Promise<PageOutcome | null> => {
    const { forwarded, PAGE_HEADER, takePage } = await server();
    const h = await nextHeaders();
    // Only trust the id when the proxy's signature over the forwarded URL holds.
    if (!forwarded(new Headers(h))) return null;
    return takePage(h.get(PAGE_HEADER));
});

const renderHere = cache(async (url: string | undefined): Promise<PageOutcome> => {
    const req = await currentRequest({ url });
    const result = await (await server()).runPage(req);
    if (result.kind === 'page') return result.outcome;

    const res = result.response;
    const location = res.headers.get('x-inertia-location') ?? (res.isRedirect() ? res.headers.get('location') : null);
    if (location) redirect(location);
    if (res.status === 404) notFound();
    throw new PageResponseError(res.status, typeof res.body === 'string' && res.body.length < 500 ? res.body : `HTTP ${res.status}`);
});

/** The page the proxy parked for this request, without running anything (the root layout reads it). */
export async function currentPage(): Promise<PageOutcome | null> {
    return parkedPage();
}

export async function requirePage<U = unknown, W = unknown>(opts: RequirePageOptions = {}): Promise<PageResult<U, W>> {
    if (!opts.url) {
        const parked = await parkedPage();
        if (process.env.SERVEROS_DEBUG_PAGES) console.info(`[requirePage] ${parked ? 'parked page' : 'no parked page: running the kernel in the render'}`);
        if (parked) return toResult<U, W>(parked);
    }
    return toResult<U, W>(await renderHere(opts.url));
}
