/** Shared HTTP types: route definitions, handlers and middleware. */
import type { Request } from './Request';
import type { HttpResponse, ResponseLike } from './responses';

export type Edition = 'cloud' | 'self-hosted';

/**
 * Where a route lives:
 * - null: any host
 * - 'dashboard': Dashboard::host() (cloud.<APP_DOMAIN>, APP_DOMAIN self-hosted, or DASHBOARD_DOMAIN)
 * - 'app': APP_DOMAIN
 * - 'workspace-subdomain': {workspace}.<APP_DOMAIN> (legacy hosts)
 * - 'host:<pattern>': a literal host, `{param}` allowed (a package's Route::domain(...))
 */
export type DomainKind = null | 'dashboard' | 'app' | 'workspace-subdomain' | `host:${string}`;

export interface RouteDef {
    /** Registration order (Laravel matches in this order per method). */
    order: number;
    methods: string[];
    uri: string;
    name: string | null;
    /** Per edition, the domain kind (absent edition = route not registered there). */
    domain: Partial<Record<Edition, DomainKind>>;
    /** 'App\\Http\\Controllers\\Foo@bar', 'App\\Http\\Controllers\\Invokable', or 'Closure'. */
    action: string;
    /** Route middleware as declared (aliases expanded), e.g. 'App\\Http\\Middleware\\ThrottlePerRoute:10,1'. */
    middleware: string[];
    /** Final ordered stack (groups expanded, priority-sorted) from route:list -vv. */
    middlewareResolved: string[];
    withoutMiddleware: string[];
    wheres: Record<string, string>;
    bindingFields: Record<string, string>;
    /** Implicit model bindings: param -> PHP model class. */
    modelBindings: Record<string, string>;
    /** Route defaults (e.g. `tool` for /api/v1 routes); values can be any JSON. */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    defaults: Record<string, any>;
    editions: Edition[];
    /** Inertia component rendered by this route (pages.json), if any. */
    page: string | null;
}

/** Route parameters handed to handlers: bound models and raw strings. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type RouteParams = Record<string, any>;

export type Handler = (req: Request, params: RouteParams) => Promise<ResponseLike> | ResponseLike;

export type Next = (req: Request) => Promise<HttpResponse>;

/** Middleware with Laravel's handle($request, $next, ...$params) shape. */
export type Middleware = (req: Request, next: Next, ...params: string[]) => Promise<HttpResponse>;

/** Marks a handler/middleware/job... as not yet ported (parity counts these). */
export const NOT_PORTED = Symbol.for('serveros.notPorted');

export interface NotPorted {
    [NOT_PORTED]: string;
}

export function notPorted<T extends (...args: never[]) => unknown>(what: string, fallback: T): T & NotPorted {
    return Object.assign(fallback, { [NOT_PORTED]: what });
}

export function isNotPorted(value: unknown): boolean {
    return typeof value === 'function' && NOT_PORTED in (value as object);
}

/** Controller audit markers (#[Audited] / #[NotAudited('why')]). */
export interface AuditMeta {
    audited?: boolean | string[];
    notAudited?: Record<string, string> | string;
}
