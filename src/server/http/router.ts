/**
 * Route matching and URL generation over the generated registry
 * (`routes.generated.ts`, from port/manifest routes + route_meta).
 *
 *   matchRoute('POST', 'cloud.serveros.test', '/acme/machines')  -> { def, parameters } | 405 | null
 *   route('machines.show', { workspace, machine })                 -> 'https://cloud.serveros.test/acme/machines/3'
 */
import { config } from '@/server/laravel/config';
import { scoped } from '@/server/context';
import { Dashboard } from '@/server/support/Workspaces/Dashboard';
import { Edition } from '@/server/support/Edition';
import { routeDefs } from './routes.generated';
import type { DomainKind, RouteDef } from './types';
import type { Request } from './Request';

interface Compiled {
    def: RouteDef;
    path: RegExp;
    pathParams: string[];
    domain: { kind: DomainKind } | null;
}

let compiledCache: { edition: string; routes: Compiled[]; byName: Map<string, RouteDef> } | null = null;
/** Routes added at runtime (tests' Route::post(...) helpers, extensions). */
const extraRoutes: RouteDef[] = [];

function escapeRe(s: string): string {
    return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Symfony-style compile: {p} -> [^/]+ (or the where), {p?} optional with its leading slash. */
function compileUri(uri: string, wheres: Record<string, string>): { re: RegExp; params: string[] } {
    const params: string[] = [];
    const clean = uri.replace(/^\/+|\/+$/g, '');
    if (clean === '') return { re: /^\/$/, params };
    let pattern = '';
    for (const segment of clean.split('/')) {
        const optional = /^\{(\w+)\?\}$/.exec(segment);
        if (optional) {
            params.push(optional[1]);
            pattern += `(?:/(${wheres[optional[1]] ?? '[^/]+'}))?`;
            continue;
        }
        let seg = '';
        let last = 0;
        for (const m of segment.matchAll(/\{(\w+)(?::\w+)?\}/g)) {
            seg += escapeRe(segment.slice(last, m.index));
            params.push(m[1]);
            seg += `(${wheres[m[1]] ?? '[^/]+'})`;
            last = (m.index ?? 0) + m[0].length;
        }
        seg += escapeRe(segment.slice(last));
        pattern += '/' + seg;
    }
    return { re: new RegExp(`^${pattern}$`, 's'), params };
}

export function domainHost(kind: DomainKind): string | null {
    const appDomain = String(config('app.domain') ?? '').toLowerCase();
    switch (kind) {
        case 'dashboard':
            return Dashboard.host();
        case 'app':
            return appDomain;
        case 'workspace-subdomain':
            return `{workspace}.${appDomain}`;
        default:
            return typeof kind === 'string' && kind.startsWith('host:') ? kind.slice(5).toLowerCase() : null;
    }
}

/**
 * Packages' routes and route rewrites (App\Support\Extensions\Extensions::routes and its
 * middleware slots), set by the Extensions port. `defs()` adds the slot routes, `transform()`
 * can rewrite (middleware slots) or drop (a conditional route like CommunityLicense's) any route.
 * Read when the routes compile: after `flushRouteCache()`, like Laravel reloading routes/web.php.
 */
export interface PackageRouteSource {
    defs(): RouteDef[];
    transform(def: RouteDef): RouteDef | null;
}
const packageRouteKey = Symbol.for('serveros.router.packageRoutes');
const packageRoutes: { source: PackageRouteSource | null } = ((globalThis as unknown as Record<symbol, { source: PackageRouteSource | null }>)[packageRouteKey] ??= { source: null });

export function setPackageRouteSource(source: PackageRouteSource | null): void {
    packageRoutes.source = source;
    flushRouteCache();
}

function compiled() {
    const edition = Edition.current();
    if (compiledCache && compiledCache.edition === edition) return compiledCache;
    const routes: Compiled[] = [];
    const byName = new Map<string, RouteDef>();
    const source = packageRoutes.source;
    for (const raw of [...routeDefs, ...extraRoutes, ...(source?.defs() ?? [])]) {
        const def = source ? source.transform(raw) : raw;
        if (def === null) continue;
        if (!def.editions.includes(edition)) continue;
        const { re, params } = compileUri(def.uri, def.wheres);
        const kind = def.domain[edition] ?? null;
        routes.push({ def, path: re, pathParams: params, domain: kind ? { kind } : null });
        if (def.name && !byName.has(def.name)) byName.set(def.name, def);
    }
    routes.sort((a, b) => a.def.order - b.def.order);
    compiledCache = { edition, routes, byName };
    return compiledCache;
}

/** Drop compiled routes (after config('serveros.edition') or app.domain changes in tests). */
export function flushRouteCache(): void {
    compiledCache = null;
}

/** Route::post(...) at runtime (tests' helper routes). */
export function addRoute(def: Omit<RouteDef, 'order'> & { order?: number }): void {
    extraRoutes.push({ order: 100000 + extraRoutes.length, ...def });
    flushRouteCache();
}

/** Drop the most recently added runtime route (tests re-registering a route). */
export function removeLastExtraRoute(): void {
    extraRoutes.pop();
    flushRouteCache();
}

export function removeExtraRoutes(): void {
    extraRoutes.length = 0;
    flushRouteCache();
}

function matchDomain(kind: DomainKind, host: string): Record<string, string> | null {
    const pattern = domainHost(kind);
    if (pattern === null) return {};
    if (!pattern.includes('{')) return host === pattern ? {} : null;
    const re = new RegExp('^' + escapeRe(pattern).replace(/\\\{(\w+)\\\}/g, '(?<$1>[^.]+)') + '$');
    const m = re.exec(host);
    return m ? { ...(m.groups ?? {}) } : null;
}

export type MatchResult = { def: RouteDef; parameters: Record<string, string> } | { methodNotAllowed: string[] } | null;

/** Laravel RouteCollection::match: first route (registration order) matching method, host and path. */
export function matchRoute(method: string, host: string, pathname: string): MatchResult {
    const m = method.toUpperCase();
    const path = '/' + pathname.replace(/^\/+/, '').replace(/\/+$/, '');
    const others = new Set<string>();
    for (const c of compiled().routes) {
        const domainParams = c.domain ? matchDomain(c.domain.kind, host.toLowerCase()) : {};
        if (domainParams === null) continue;
        const pm = c.path.exec(path === '' ? '/' : path);
        if (!pm) continue;
        if (!c.def.methods.includes(m)) {
            c.def.methods.forEach((x) => others.add(x));
            continue;
        }
        const parameters: Record<string, string> = { ...domainParams };
        c.pathParams.forEach((name, i) => {
            const v = pm[i + 1];
            if (v !== undefined) parameters[name] = safeDecode(v);
        });
        for (const [k, v] of Object.entries(c.def.defaults)) if (!(k in parameters)) parameters[k] = v;
        return { def: c.def, parameters };
    }
    if (others.size) return { methodNotAllowed: [...others] };
    return null;
}

function safeDecode(v: string): string {
    try {
        return decodeURIComponent(v);
    } catch {
        return v;
    }
}

export function routeByName(name: string): RouteDef | undefined {
    return compiled().byName.get(name);
}

/** Route::has(). */
export function hasRoute(...names: string[]): boolean {
    return names.every((n) => compiled().byName.has(n));
}

export function allRoutes(): RouteDef[] {
    return compiled().routes.map((c) => c.def);
}

export class UrlGenerationException extends Error {}

interface RoutableModel {
    getAttribute(key: string): unknown;
    getRouteKey?: () => unknown;
    getKey(): unknown;
}

function isRoutable(v: unknown): v is RoutableModel {
    return typeof v === 'object' && v !== null && typeof (v as RoutableModel).getAttribute === 'function' && typeof (v as RoutableModel).getKey === 'function';
}

function routeKeyOf(value: unknown, field?: string): string {
    if (isRoutable(value)) {
        if (field) return String(value.getAttribute(field));
        if (typeof value.getRouteKey === 'function') return String(value.getRouteKey());
        return String(value.getKey());
    }
    if (typeof value === 'boolean') return value ? '1' : '0';
    return String(value);
}

/** PHP rawurlencode(): everything but A-Z a-z 0-9 - _ . ~ as %XX (UTF-8 bytes). */
export function rawurlencode(value: string): string {
    return encodeURIComponent(value).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
}

/**
 * A path parameter as Laravel's RouteUrlGenerator writes it: encodeParameter() escapes % ? #,
 * then the whole URL goes through rawurlencode() with / @ : ; , = + ! * | & (and %) put back.
 * Net effect: rawurlencode() with those characters left as they are, and % ? # encoded.
 */
export function encodeRouteParameter(value: string): string {
    return rawurlencode(value).replace(/%(2F|40|3A|3B|2C|3D|2B|21|2A|7C|26)/g, (m) => decodeURIComponent(m));
}

/** http_build_query(..., PHP_QUERY_RFC3986) for route()'s extra parameters. */
function buildQuery(extra: Record<string, unknown>): string {
    const parts: string[] = [];
    const add = (key: string, v: unknown) => {
        if (v === null || v === undefined) return;
        if (Array.isArray(v)) v.forEach((x, i) => add(`${key}[${i}]`, x));
        else if (typeof v === 'object' && !isRoutable(v)) for (const [k, x] of Object.entries(v as Record<string, unknown>)) add(`${key}[${k}]`, x);
        else parts.push(`${rawurlencode(key)}=${rawurlencode(routeKeyOf(v))}`);
    };
    for (const [k, v] of Object.entries(extra)) add(k, v);
    return parts.length ? '?' + parts.join('&') : '';
}

/** The current request root (scheme://host[:port]) or APP_URL outside a request. */
export function currentRoot(): string {
    const req = scoped<Request>('request');
    if (req) return req.root();
    return String(config('app.url') ?? 'http://localhost').replace(/\/+$/, '');
}

/**
 * URL::formatHostUsing / formatPathUsing (AppServiceProvider: CustomDomains::mapRoot / mapPath):
 * given a route's filled path ('/acme/machines', no query), the absolute URL it should have
 * instead ('https://ops.acme.test/machines'), or null to leave it alone.
 */
export type RouteUrlFormatter = (path: string, def: RouteDef) => string | null;
const routeUrlFormatKey = Symbol.for('serveros.router.urlFormat');
const routeUrlFormat: { fn: RouteUrlFormatter | null } = ((globalThis as unknown as Record<symbol, { fn: RouteUrlFormatter | null }>)[routeUrlFormatKey] ??= { fn: null });

export function formatRouteUrlsUsing(fn: RouteUrlFormatter | null): void {
    routeUrlFormat.fn = fn;
}

/**
 * route(name, params, absolute): Laravel's URL generator. Params can be an object,
 * a single value/model (fills the first parameter) or a positional array.
 * Unused params become the query string.
 */
export function route(name: string, params: unknown = {}, absolute = true): string {
    const def = routeByName(name);
    if (!def) throw new Error(`Route [${name}] not defined.`);
    const edition = Edition.current();
    const kind = def.domain[edition] ?? null;
    const domainPattern = domainHost(kind);
    const uriParams = [...(domainPattern ?? '').matchAll(/\{(\w+)\??\}/g), ...def.uri.matchAll(/\{(\w+)(?::\w+)?(\?)?\}/g)].map((m) => m[1]);
    const names = [...new Set(uriParams)];
    const defaults = scoped<Record<string, unknown>>('url.defaults') ?? {};
    let given: Record<string, unknown>;
    if (Array.isArray(params)) {
        given = {};
        params.forEach((v, i) => {
            if (i < names.length) given[names[i]] = v;
        });
    } else if (params === null || params === undefined) {
        given = {};
    } else if (typeof params !== 'object' || isRoutable(params)) {
        given = names.length ? { [names[0]]: params } : {};
    } else {
        given = { ...(params as Record<string, unknown>) };
    }
    const value = (p: string) => (given[p] !== undefined ? given[p] : defaults[p]);
    const fill = (template: string, optionalAllowed: boolean) =>
        template.replace(/\{(\w+)(?::(\w+))?(\?)?\}/g, (_, p: string, field: string | undefined, optional: string | undefined) => {
            const v = value(p);
            if (v === undefined || v === null || v === '') {
                if (optional && optionalAllowed) return '';
                throw new UrlGenerationException(`Missing required parameter for [Route: ${name}] [URI: ${def.uri}] [Missing parameter: ${p}].`);
            }
            return encodeRouteParameter(routeKeyOf(v, field ?? def.bindingFields[p]));
        });
    let path = fill(def.uri.replace(/^\/+/, ''), true).replace(/\/+$/, '');
    path = '/' + path;
    if (path !== '/') path = path.replace(/\/+$/, '');
    const extra: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(given)) if (!names.includes(k)) extra[k] = v;
    const query = buildQuery(extra);
    const formatted = routeUrlFormat.fn?.(path, def) ?? null;
    if (formatted !== null) {
        // UrlGenerator::format then RouteUrlGenerator::to: a relative URL drops the scheme and host.
        const full = formatted.replace(/^\/+|\/+$/g, '') + query;
        return absolute ? full : '/' + full.replace(/^(\/\/|[^/?])+/, '').replace(/^\/+/, '');
    }
    const rel = (path === '/' ? '/' : path) + query;
    if (!absolute) return rel;
    let root = currentRoot();
    if (domainPattern) {
        const base = new URL(root);
        const host = fill(domainPattern, false);
        const port = base.port && !['80', '443'].includes(base.port) ? `:${base.port}` : '';
        root = `${base.protocol}//${host}${port}`;
    }
    return root + (rel === '/' ? '' : rel);
}

/** url(path): absolute URL on the current root. */
export function url(path = ''): string {
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(path)) return path;
    const p = path.replace(/^\/+/, '');
    return currentRoot() + (p ? '/' + p : '');
}
