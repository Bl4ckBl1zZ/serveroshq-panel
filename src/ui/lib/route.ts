/**
 * Client-side route(): the Wayfinder replacement. Uses the generated map and the
 * hosts the server shares (see `configureRoutes`, fed from shared props).
 *
 *   route('machines.show', { workspace: 'acme', machine: 3 })  -> '/acme/machines/3' (same host)
 */
import { requestScope } from './requestScope';
import { routes } from './routes.generated';

export interface ClientRoute {
    uri: string;
    methods: string[];
    domain: Partial<Record<'cloud' | 'self-hosted', string | null>>;
    bindingFields: Record<string, string>;
}

export interface RouteConfig {
    edition: 'cloud' | 'self-hosted';
    /** APP_DOMAIN */
    appDomain: string;
    /** Dashboard::host() */
    dashboardHost: string;
    /** scheme://host[:port] of the current page. */
    origin: string;
}

let current: RouteConfig = { edition: 'self-hosted', appDomain: 'localhost', dashboardHost: 'localhost', origin: '' };

/** The browser's settings; on the server, the request's (see requestScope). */
export function configureRoutes(config: Partial<RouteConfig>): void {
    current = { ...current, ...config };
}

type Param = string | number | boolean | { id?: number | string; slug?: string; [k: string]: unknown } | null | undefined;

function keyOf(v: Param, field?: string): string {
    if (v !== null && typeof v === 'object') return String(field ? v[field] : (v.slug ?? v.id));
    if (typeof v === 'boolean') return v ? '1' : '0';
    return String(v);
}

/** PHP rawurlencode(): everything but A-Z a-z 0-9 - _ . ~ as %XX. Query keys and values (RFC 3986). */
export function rawurlencode(value: string): string {
    return encodeURIComponent(value).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
}

/**
 * A path parameter as Laravel's RouteUrlGenerator writes it: rawurlencode() with
 * / @ : ; , = + ! * | & left as they are (service keys like docker:abc), and % ? # encoded.
 */
export function encodeRouteParameter(value: string): string {
    return rawurlencode(value).replace(/%(2F|40|3A|3B|2C|3D|2B|21|2A|7C|26)/g, (m) => decodeURIComponent(m));
}

export function route(name: string, params: Record<string, Param> | Param | Param[] = {}, absolute = false): string {
    const r = routes[name];
    if (!r) throw new Error(`Route [${name}] not defined.`);
    const names = [...r.uri.matchAll(/\{(\w+)(?::\w+)?\??\}/g)].map((m) => m[1]);
    let given: Record<string, Param>;
    if (Array.isArray(params)) given = Object.fromEntries(params.map((v, i) => [names[i], v]));
    else if (params === null || typeof params !== 'object' || 'id' in params || 'slug' in params) given = names.length ? { [names[0]]: params as Param } : {};
    else given = { ...(params as Record<string, Param>) };
    const path =
        '/' +
        r.uri
            .replace(/\{(\w+)(?::(\w+))?(\?)?\}/g, (_, p: string, field: string | undefined, optional: string | undefined) => {
                const v = given[p];
                if (v === undefined || v === null || v === '') {
                    if (optional) return '';
                    throw new Error(`Missing required parameter for [Route: ${name}] [Missing parameter: ${p}].`);
                }
                return encodeRouteParameter(keyOf(v, field ?? r.bindingFields[p]));
            })
            .replace(/^\/+|\/+$/g, '');
    const query = Object.entries(given)
        .filter(([k, v]) => !names.includes(k) && v !== undefined && v !== null)
        .map(([k, v]) => `${rawurlencode(k)}=${rawurlencode(keyOf(v))}`)
        .join('&');
    const rel = (path === '/' ? '/' : path.replace(/\/+$/, '')) + (query ? `?${query}` : '');
    const config = requestScope()?.routes ?? current;
    const kind = r.domain[config.edition] ?? null;
    const host = kind === 'dashboard' ? config.dashboardHost : kind === 'app' ? config.appDomain : kind === 'workspace-subdomain' ? `${keyOf(given.workspace)}.${config.appDomain}` : null;
    if (host && config.origin) {
        const origin = new URL(config.origin);
        if (origin.hostname !== host || absolute) return `${origin.protocol}//${host}${origin.port ? ':' + origin.port : ''}${rel === '/' ? '' : rel}`;
    }
    return absolute && config.origin ? config.origin + rel : rel;
}
