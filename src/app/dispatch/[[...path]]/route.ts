/**
 * The kernel's entry for everything that isn't a page navigation (proxy.ts
 * rewrites those requests here). The original URL and client address come
 * from the proxy's signed headers; without a valid signature the /dispatch
 * prefix is stripped from this request's own URL.
 */
import { server } from '@/serverRuntime';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

async function handle(request: Request): Promise<Response> {
    const { bootHttp, DISPATCH_PREFIX, dispatchWeb, forwarded, Request: KernelRequest } = await server();
    await bootHttp();
    const trusted = forwarded(request.headers);
    let url = trusted?.url;
    if (!url) {
        const u = new URL(request.url);
        u.pathname = u.pathname.startsWith(DISPATCH_PREFIX) ? u.pathname.slice(DISPATCH_PREFIX.length) || '/' : u.pathname;
        url = u.toString();
    }
    const req = await KernelRequest.fromWeb(request, { url, ip: trusted?.ip });
    return dispatchWeb(req);
}

export const GET = handle;
export const HEAD = handle;
export const POST = handle;
export const PUT = handle;
export const PATCH = handle;
export const DELETE = handle;
export const OPTIONS = handle;
