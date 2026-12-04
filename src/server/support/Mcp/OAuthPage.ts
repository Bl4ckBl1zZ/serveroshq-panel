/** App\Support\Mcp\OAuthPage: the consent page's problem answer, never framed. */
import { scoped } from '@/server/context';
import { inertia } from '@/server/http/inertia';
import type { Request } from '@/server/http/Request';
import type { HttpResponse } from '@/server/http/responses';

export const OAuthPage = {
    /** The consent page showing a problem instead of the form (PHP renders it for `request()`). */
    async problem(message: string, req: Request | null = null): Promise<HttpResponse> {
        const request = req ?? scoped<Request>('request')!;
        return OAuthPage.frameless(await inertia('auth/OAuthAuthorize', { problem: message }).toResponse(request));
    },

    /** X-Frame-Options, CSP frame-ancestors and Referrer-Policy on the answer. */
    frameless<T extends HttpResponse>(response: T): T {
        response.headers.set('X-Frame-Options', 'DENY');
        response.headers.set('Content-Security-Policy', "frame-ancestors 'none'");
        response.headers.set('Referrer-Policy', 'no-referrer');
        return response;
    },
};
