/**
 * The one door from Next.js into the server code.
 *
 * `next build` bundles each entry (the proxy, the page render, the /dispatch route handler) on
 * its own, so a server module they all import would be loaded once per entry: classes,
 * enum-like cases and module state (the ORM's model registry, boot flags, listener lists) would
 * exist two or three times in one process. To rule that out at the root, Next never bundles
 * `src/server`: `scripts/build-server.mjs` compiles this module and everything it reaches into
 * `.server/` (one module graph), and the Next side loads it once per process at run time through
 * `src/serverRuntime.ts`. Next code may import *types* from `@/server/*`, never values (ESLint
 * enforces it).
 *
 * Add here what a Next entry needs; keep the list small.
 */
export { bootHttp } from './http/boot';
export {
    classify,
    clientIp,
    DISPATCH_PREFIX,
    ensureSessionCookie,
    forwarded,
    INTERNAL_HEADERS,
    IP_HEADER,
    isBrowserNavigation,
    originalUrl,
    SIGNATURE_HEADER,
    signForwarded,
    URL_HEADER,
    withCookie,
} from './http/entry';
export { dispatchWeb, serializeCookie } from './http/kernel';
export { Request } from './http/Request';
export { PUBLIC_FILE_PREFIX, publicFile, publicFileResponse, publicLinkResponse } from './http/publicLinks';
export { isUnmatchedNavigation, PAGE_HEADER, runPage, setCookieHeaders, stashPage, takePage } from './http/pageRender';
export { routedUrl } from './http/middleware/app/ResolveCustomDomain';
export { sessionConfig } from './http/sessionHandlers';
export { config } from './laravel/config';
export { loadEnvFiles } from './laravel/env';
export { Edition } from './support/Edition';
export { Dashboard } from './support/Workspaces/Dashboard';
export { extensions } from './support/Extensions/Extensions';
export { serverModuleLoads } from './context';
