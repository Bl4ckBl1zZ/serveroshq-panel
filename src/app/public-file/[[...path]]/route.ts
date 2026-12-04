/**
 * Files in public/ (proxy.ts rewrites GET and HEAD requests for one here): served from disk on
 * every request, so a file written after `next start` (a daemon release, an upload behind
 * storage:link) is there at its URL, with Caddy's headers (server/http/publicLinks.ts). A route
 * handler, not the proxy's own response, because Next drops Content-Length from a proxy response.
 */
import { server } from '@/serverRuntime';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

async function handle(request: Request): Promise<Response> {
    const { PUBLIC_FILE_PREFIX, publicFileResponse } = await server();
    const { pathname } = new URL(request.url);
    const own = pathname.startsWith(PUBLIC_FILE_PREFIX) ? pathname.slice(PUBLIC_FILE_PREFIX.length) || '/' : pathname;
    return publicFileResponse(request.method, own, request.headers) ?? new Response('Not Found', { status: 404 });
}

export const GET = handle;
export const HEAD = handle;
