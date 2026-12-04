/**
 * Helpers for the HTTP layer tests: inline routes through the real kernel and
 * a tiny browser that keeps the cookies responses set (encrypted, as sent).
 */
import fs from 'node:fs';
import path from 'node:path';
import { handle } from '@/server/http/kernel';
import { Request } from '@/server/http/Request';
import type { HttpResponse } from '@/server/http/responses';
import { registerModels } from '@/server/orm/Model';
import { User } from '@/server/models/User';
import { Workspace } from '@/server/models/Workspace';
import { testRoute, type TestRouteOptions } from '@tests/harness/routes';
import { addRoute, removeLastExtraRoute } from '@/server/http/router';
import type { Handler } from '@/server/http/types';

registerModels([User, Workspace] as never[]);

export { User, Workspace };

export const BASE = 'https://serveros.test';

export function fixture<T = Record<string, unknown>>(name: string): T {
    return JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '../../fixtures/http', name), 'utf8')) as T;
}

export function webRoute(
    method: string,
    uri: string,
    handler: Handler,
    middleware: string[] = ['web'],
    options: Omit<TestRouteOptions, 'middleware'> & { withoutMiddleware?: string[]; page?: string } = {},
) {
    const { withoutMiddleware = [], page = null, ...rest } = options;
    const def = testRoute(method, uri, handler, { ...rest, middleware });
    if (!withoutMiddleware.length && !page) return def;
    // testRoute registered a copy: re-register with the extra fields.
    removeLastExtraRoute();
    const full = { ...def, withoutMiddleware, page };
    addRoute(full);
    return full;
}

export interface SendOptions {
    body?: Record<string, unknown>;
    headers?: Record<string, string>;
    cookies?: Record<string, string>;
}

/** Keeps cookies between requests like a browser (values as the server sent them). */
export class Browser {
    cookies: Record<string, string> = {};
    last: { req: Request; res: HttpResponse } | null = null;

    async send(method: string, uri: string, opts: SendOptions = {}): Promise<HttpResponse> {
        const url = uri.startsWith('http') ? uri : BASE + uri;
        const cookies = { ...this.cookies, ...(opts.cookies ?? {}) };
        const req = new Request(url, {
            method,
            headers: { accept: 'text/html', ...(opts.headers ?? {}) },
            body: opts.body ?? {},
            cookies,
        });
        const res = await handle(req);
        for (const c of res.cookies) {
            if ((c.minutes ?? 0) < 0) delete this.cookies[c.name];
            else this.cookies[c.name] = c.value;
        }
        this.last = { req, res };
        return res;
    }

    get(uri: string, opts: SendOptions = {}) {
        return this.send('GET', uri, opts);
    }

    post(uri: string, body: Record<string, unknown> = {}, opts: SendOptions = {}) {
        return this.send('POST', uri, { ...opts, body });
    }
}

export async function bodyText(res: HttpResponse): Promise<string> {
    if (res.body === null) return '';
    if (typeof res.body === 'string') return res.body;
    return new Response(res.body).text();
}

export async function bodyJson<T = unknown>(res: HttpResponse): Promise<T> {
    return JSON.parse(await bodyText(res)) as T;
}

export async function makeUser(attrs: Record<string, unknown> = {}): Promise<User> {
    return (await User.forceCreate({
        name: 'Ada',
        email: `ada${Math.random().toString(36).slice(2, 8)}@example.com`,
        password: 'password',
        email_verified_at: new Date(),
        ...attrs,
    })) as User;
}
