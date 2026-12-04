/** Illuminate\Cookie\Middleware\AddQueuedCookiesToResponse: Cookie.queue(...) cookies go on the response. */
import { cookieJar } from '../../cookies';
import type { Middleware } from '../../types';

export const addQueuedCookiesToResponse: Middleware = async (req, next) => {
    const res = await next(req);
    for (const cookie of cookieJar().getQueuedCookies()) {
        res.cookies = res.cookies.filter((c) => c.name !== cookie.name || (c.path ?? '/') !== (cookie.path ?? '/'));
        res.cookies.push(cookie);
    }
    return res;
};
