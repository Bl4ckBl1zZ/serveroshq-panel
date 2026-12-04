/**
 * Where a dispatched request is rewritten to: the same URL under /dispatch, on the request's own
 * origin. Built from `request.url`, not `request.nextUrl`: NextURL turns a 127.0.0.1 or [::1] host
 * into `localhost`, and a rewrite to another origin than the server's is proxied over the network
 * (to whatever `localhost` resolves to). With `next start -H 127.0.0.1` every form and API call
 * then failed with 500. next.config.ts sets skipProxyUrlNormalize so Next keeps the origin as given.
 */
export function dispatchTarget(requestUrl: string, prefix: string): URL {
    const target = new URL(requestUrl);
    target.pathname = prefix + (target.pathname === '/' ? '' : target.pathname);
    return target;
}
