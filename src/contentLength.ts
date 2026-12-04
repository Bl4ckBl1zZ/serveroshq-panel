/**
 * Next.js drops Content-Length from every route handler and proxy response (send-response.js,
 * FORBIDDEN_HEADERS), so files went out chunked, with no length for a download's progress or a
 * HEAD request. A response that knows its length says so in CONTENT_LENGTH_HEADER, which Next
 * passes on; patchServerResponse (run once by src/instrumentation.ts) turns it back into
 * Content-Length just before the head is written, as Caddy's file server sent it.
 */
import type http from 'node:http';

export const CONTENT_LENGTH_HEADER = 'x-serveros-content-length';

const PATCHED = Symbol.for('serveros.contentLength.patched');

export function patchServerResponse(ServerResponse: typeof http.ServerResponse): void {
    const proto = ServerResponse.prototype as http.ServerResponse & { [PATCHED]?: boolean };
    if (proto[PATCHED]) return;
    proto[PATCHED] = true;
    const writeHead = proto.writeHead;
    proto.writeHead = function (this: http.ServerResponse, ...args: unknown[]) {
        const length = this.getHeader(CONTENT_LENGTH_HEADER);
        if (length !== undefined) {
            this.removeHeader(CONTENT_LENGTH_HEADER);
            if (/^\d+$/.test(String(length)) && !this.hasHeader('content-encoding')) {
                this.removeHeader('transfer-encoding');
                this.setHeader('content-length', String(length));
            }
        }
        return (writeHead as (...a: unknown[]) => http.ServerResponse).apply(this, args);
    } as typeof proto.writeHead;
}
