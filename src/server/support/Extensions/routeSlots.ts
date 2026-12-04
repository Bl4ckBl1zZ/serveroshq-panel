/**
 * The route side of App\Support\Extensions\Extensions: `routes(slot, register)` and the
 * middleware slots that land in route stacks (`workspace`, `workspace-sign-in`).
 *
 * A package registers its routes with a small builder instead of Laravel's Route facade:
 *
 *   extensions().routes(Extensions.WORKSPACE, (r) => {
 *       r.get('ledger', handler).name('workspace.ledger');
 *   });
 *   extensions().routes(Extensions.SUBDOMAINS, (r) => {
 *       r.domain(`docs.${config('app.domain')}`).get('/', handler);
 *   });
 *
 * Each slot sits where `app(Extensions::class)->loadRoutes(...)` sits in routes/*.php, with
 * that group's prefix, domain, wheres, bindings and middleware, so slot routes are matched in
 * the same order as Laravel's. They are compiled with the rest of the routes: after
 * `reloadRoutes()` (Laravel reloading routes/web.php), or the next `flushRouteCache()`.
 */
import { closureKey, registerClosure } from '@/server/http/handlers';
import { flushRouteCache, setPackageRouteSource } from '@/server/http/router';
import { routeDefs } from '@/server/http/routes.generated';
import type { DomainKind, Handler, RouteDef } from '@/server/http/types';
import { InvalidArgumentException } from '@/server/models/exceptions';

/** bootstrap/app.php's `web` group (port/manifest/middleware.json). */
const WEB_GROUP = [
    'App\\Http\\Middleware\\SecurityHeaders',
    'App\\Http\\Middleware\\RestoreCustomDomain',
    'App\\Http\\Middleware\\AdminOnMainDomain',
    'Illuminate\\Cookie\\Middleware\\EncryptCookies',
    'Illuminate\\Cookie\\Middleware\\AddQueuedCookiesToResponse',
    'Illuminate\\Session\\Middleware\\StartSession',
    'Illuminate\\View\\Middleware\\ShareErrorsFromSession',
    'Illuminate\\Foundation\\Http\\Middleware\\PreventRequestForgery',
    'Illuminate\\Routing\\Middleware\\SubstituteBindings',
    'App\\Http\\Middleware\\BindCustomDomainSession',
    'App\\Http\\Middleware\\SetLocale',
    'App\\Http\\Middleware\\HandleAppearance',
    'App\\Http\\Middleware\\HandleInertiaRequests',
    'Illuminate\\Http\\Middleware\\AddLinkHeadersForPreloadedAssets',
    'App\\Http\\Middleware\\AccountGuard',
    'App\\Http\\Middleware\\RunPackageWebMiddleware',
    'App\\Http\\Middleware\\TrackViewAs',
    'App\\Http\\Middleware\\AllowWorkspacePasskeys',
    'App\\Http\\Middleware\\RunPackageWebMiddleware:web-end',
];
const GROUPS: Record<string, string[]> = {
    web: WEB_GROUP,
    api: ['Illuminate\\Routing\\Middleware\\SubstituteBindings'],
};
/** The kernel's middleware priority (port/manifest/middleware.json `priority`). */
const PRIORITY = [
    'Illuminate\\Foundation\\Http\\Middleware\\HandlePrecognitiveRequests',
    'Illuminate\\Cookie\\Middleware\\EncryptCookies',
    'Illuminate\\Cookie\\Middleware\\AddQueuedCookiesToResponse',
    'Illuminate\\Session\\Middleware\\StartSession',
    'Illuminate\\View\\Middleware\\ShareErrorsFromSession',
    'App\\Http\\Middleware\\BindCustomDomainSession',
    'Illuminate\\Contracts\\Auth\\Middleware\\AuthenticatesRequests',
    'Illuminate\\Routing\\Middleware\\ThrottleRequests',
    'Illuminate\\Routing\\Middleware\\ThrottleRequestsWithRedis',
    'Illuminate\\Contracts\\Session\\Middleware\\AuthenticatesSessions',
    'Illuminate\\Routing\\Middleware\\SubstituteBindings',
    'Illuminate\\Auth\\Middleware\\Authorize',
];

/** bootstrap/app.php aliases (as `MIDDLEWARE_ALIASES` in http/middleware; copied to keep this module free of the middleware graph). */
const MIDDLEWARE_ALIASES: Record<string, string> = {
    auth: 'Illuminate\\Auth\\Middleware\\Authenticate',
    can: 'Illuminate\\Auth\\Middleware\\Authorize',
    guest: 'Illuminate\\Auth\\Middleware\\RedirectIfAuthenticated',
    'password.confirm': 'App\\Http\\Middleware\\RequirePasswordIfSet',
    signed: 'Illuminate\\Routing\\Middleware\\ValidateSignature',
    throttle: 'App\\Http\\Middleware\\ThrottlePerRoute',
    verified: 'Illuminate\\Auth\\Middleware\\EnsureEmailIsVerified',
};

function aliased(spec: string): string {
    const i = spec.indexOf(':');
    const name = i === -1 ? spec : spec.slice(0, i);
    const cls = MIDDLEWARE_ALIASES[name] ?? name;
    return i === -1 ? cls : `${cls}${spec.slice(i)}`;
}

/** Route::middleware(...)->middleware(): aliases resolved, groups kept by name (as Laravel's `middleware()`). */
function declared(list: string[]): string[] {
    return list.map((spec) => (GROUPS[spec] ? spec : aliased(spec)));
}

/** Groups expanded, duplicates dropped, then the priority list applied (Router::gatherRouteMiddleware). */
function resolve(list: string[]): string[] {
    const out: string[] = [];
    const add = (spec: string) => {
        if (GROUPS[spec]) return GROUPS[spec].forEach(add);
        const cls = aliased(spec);
        if (!out.includes(cls)) out.push(cls);
    };
    list.forEach(add);
    const rank = (spec: string) => {
        const name = spec.split(':')[0];
        const i = PRIORITY.indexOf(name);
        if (i >= 0) return i;
        if (name.endsWith('\\Authenticate')) return PRIORITY.indexOf('Illuminate\\Contracts\\Auth\\Middleware\\AuthenticatesRequests');
        if (name.endsWith('\\ThrottlePerRoute')) return PRIORITY.indexOf('Illuminate\\Routing\\Middleware\\ThrottleRequests');
        return -1;
    };
    const slots = out.map((m, i) => ({ m, i, r: rank(m) })).filter((x) => x.r >= 0);
    const sorted = [...slots].sort((a, b) => a.r - b.r || a.i - b.i);
    const result = [...out];
    slots.forEach((slot, k) => (result[slot.i] = sorted[k].m));
    return result;
}

/** One route a package declared, before its group is applied. */
interface PendingDef {
    methods: string[];
    uri: string;
    name: string | null;
    domain: string | null;
    middleware: string[];
    wheres: Record<string, string>;
    handler: Handler;
}

export class PendingRoute {
    constructor(private readonly def: PendingDef) {}

    name(name: string): this {
        this.def.name = (this.def.name ?? '') + name;
        return this;
    }

    middleware(list: string | string[]): this {
        this.def.middleware.push(...(Array.isArray(list) ? list : [list]));
        return this;
    }

    where(param: string | Record<string, string>, pattern?: string): this {
        Object.assign(this.def.wheres, typeof param === 'string' ? { [param]: pattern ?? '' } : param);
        return this;
    }
}

interface GroupAttributes {
    prefix: string;
    name: string;
    domain: string | null;
    middleware: string[];
    wheres: Record<string, string>;
}

/** The Route facade a package's register callback gets. */
export class RouteRegistrar {
    constructor(
        private readonly into: PendingDef[],
        private readonly attributes: GroupAttributes = { prefix: '', name: '', domain: null, middleware: [], wheres: {} },
    ) {}

    private with(change: Partial<GroupAttributes>): RouteRegistrar {
        return new RouteRegistrar(this.into, { ...this.attributes, ...change });
    }

    domain(host: string): RouteRegistrar {
        return this.with({ domain: host });
    }

    prefix(prefix: string): RouteRegistrar {
        return this.with({ prefix: joinUri(this.attributes.prefix, prefix) });
    }

    name(prefix: string): RouteRegistrar {
        return this.with({ name: this.attributes.name + prefix });
    }

    middleware(list: string | string[]): RouteRegistrar {
        return this.with({ middleware: [...this.attributes.middleware, ...(Array.isArray(list) ? list : [list])] });
    }

    where(wheres: Record<string, string>): RouteRegistrar {
        return this.with({ wheres: { ...this.attributes.wheres, ...wheres } });
    }

    group(register: (r: RouteRegistrar) => void): void {
        register(this);
    }

    match(methods: string[], uri: string, handler: Handler): PendingRoute {
        const upper = methods.map((m) => m.toUpperCase());
        if (upper.includes('GET') && !upper.includes('HEAD')) upper.push('HEAD');
        const def: PendingDef = {
            methods: upper,
            uri: joinUri(this.attributes.prefix, uri),
            name: this.attributes.name === '' ? null : this.attributes.name,
            domain: this.attributes.domain,
            middleware: [...this.attributes.middleware],
            wheres: { ...this.attributes.wheres },
            handler,
        };
        this.into.push(def);
        return new PendingRoute(def);
    }

    get(uri: string, handler: Handler): PendingRoute {
        return this.match(['GET'], uri, handler);
    }

    post(uri: string, handler: Handler): PendingRoute {
        return this.match(['POST'], uri, handler);
    }

    put(uri: string, handler: Handler): PendingRoute {
        return this.match(['PUT'], uri, handler);
    }

    patch(uri: string, handler: Handler): PendingRoute {
        return this.match(['PATCH'], uri, handler);
    }

    delete(uri: string, handler: Handler): PendingRoute {
        return this.match(['DELETE'], uri, handler);
    }

    options(uri: string, handler: Handler): PendingRoute {
        return this.match(['OPTIONS'], uri, handler);
    }
}

function joinUri(prefix: string, uri: string): string {
    const parts = [prefix, uri].map((p) => p.replace(/^\/+|\/+$/g, '')).filter((p) => p !== '');
    return parts.join('/');
}

export type RouteSlotRegister = (r: RouteRegistrar) => void;

/** Where each slot's routes sit, and the group they are in (routes/web.php, api.php, mcp.php). */
interface SlotPlace {
    /** Just after this route (or before it, with `before`). */
    anchor: string;
    before?: boolean;
    group: (workspaceHome: RouteDef | undefined) => Partial<RouteDef> & { declared: string[] };
}

function byName(name: string): RouteDef | undefined {
    return routeDefs.find((d) => d.name === name);
}

const SLOTS: Record<string, SlotPlace> = {
    'sign-in': { anchor: 'oauth.callback', group: () => ({ declared: ['web'] }) },
    subdomains: { anchor: 'oauth.callback', group: () => ({ declared: ['web'] }) },
    admin: {
        anchor: 'unsubscribe.store',
        group: () => ({ declared: ['web', 'auth', 'verified', 'App\\Http\\Middleware\\StaffTwoFactor', 'can:viewAdmin'], uri: 'admin', name: 'admin.' }),
    },
    web: { anchor: 'workspace.home', before: true, group: () => ({ declared: ['web'] }) },
    workspace: {
        anchor: 'workspace.invitations.destroy',
        group: (home) => ({
            declared: home?.middleware ?? ['web'],
            uri: '{workspace:slug}',
            domain: home?.domain,
            wheres: home?.wheres ?? {},
            bindingFields: { workspace: 'slug' },
            modelBindings: { workspace: 'App\\Models\\Workspace' },
        }),
    },
    api: { anchor: 'api', group: () => ({ declared: ['api'], uri: 'api' }) },
    mcp: { anchor: 'mcp', before: true, group: () => ({ declared: ['App\\Http\\Middleware\\McpCors'] }) },
};

function anchorOrder(place: SlotPlace, index: number): number {
    // API: after the last route of routes/api.php.
    if (place.anchor === 'api') {
        const last = routeDefs.filter((d) => d.uri.startsWith('api/')).reduce((max, d) => Math.max(max, d.order), 0);
        return last + 0.5 + index / 10000;
    }
    const anchor = byName(place.anchor);
    const base = anchor?.order ?? 99999;
    return place.before ? base - 0.5 + index / 10000 : base + 0.5 + index / 10000;
}

/** Build the RouteDefs of every slot's routes (and register their handlers). */
export function compileSlotRoutes(slots: Map<string, RouteSlotRegister[]>): RouteDef[] {
    const home = byName('workspace.home');
    const defs: RouteDef[] = [];
    // Subdomain sites load ahead of sign-in routes' neighbours: keep the slot order of web.php.
    const slotOrder = ['sign-in', 'subdomains', 'admin', 'web', 'workspace', 'api', 'mcp'];
    for (const slot of slotOrder) {
        const place = SLOTS[slot];
        const pending: PendingDef[] = [];
        for (const register of slots.get(slot) ?? []) register(new RouteRegistrar(pending));
        const group = place.group(home);
        const offset = slot === 'subdomains' ? 0.25 : 0;
        pending.forEach((p, index) => {
            const uri = joinUri(group.uri ?? '', p.uri);
            const middlewareDeclared = [...declared(group.declared), ...declared(p.middleware)];
            const domain: DomainKind = p.domain !== null ? `host:${p.domain}` : ((group.domain?.cloud ?? null) as DomainKind);
            const def: RouteDef = {
                // Domain routes match ahead of the rest in Laravel's collection (as in routes.generated.ts).
                order: p.domain !== null ? 0.5 + index / 10000 : anchorOrder(place, index) + offset,
                methods: p.methods,
                uri,
                name: p.name !== null ? (group.name ?? '') + p.name : null,
                domain: { cloud: domain, 'self-hosted': p.domain !== null ? domain : ((group.domain?.['self-hosted'] ?? null) as DomainKind) },
                action: 'Closure',
                middleware: middlewareDeclared,
                middlewareResolved: resolve(middlewareDeclared),
                withoutMiddleware: [],
                wheres: { ...(group.wheres ?? {}), ...p.wheres },
                bindingFields: { ...(group.bindingFields ?? {}) },
                modelBindings: { ...(group.modelBindings ?? {}) },
                defaults: {},
                editions: ['cloud', 'self-hosted'],
                page: null,
            };
            registerClosure(closureKey(def), p.handler);
            defs.push(def);
        });
    }
    return defs;
}

const ROUTE_SLOTS = ['web', 'workspace', 'api', 'admin', 'sign-in', 'mcp', 'subdomains'];

export function assertRouteSlot(slot: string): void {
    if (!ROUTE_SLOTS.includes(slot)) throw new InvalidArgumentException(`There's no route slot called ${slot}.`);
}

/** Splice the workspace middleware slots into a workspace-group route (routes/web.php's group middleware). */
export function withWorkspaceMiddleware(def: RouteDef, signIn: string[], workspace: string[]): RouteDef {
    if (signIn.length === 0 && workspace.length === 0) return def;
    const google = 'App\\Http\\Middleware\\RequireWorkspaceGoogleSignIn';
    const twoFactor = 'App\\Http\\Middleware\\RequireWorkspaceTwoFactor';
    if (!def.middleware.includes(google) || !def.middleware.includes(twoFactor)) return def;
    const splice = (list: string[]) => {
        const out: string[] = [];
        for (const spec of list) {
            if (spec === twoFactor) out.push(...signIn.filter((m) => !out.includes(m)));
            out.push(spec);
            if (spec === twoFactor) out.push(...workspace.filter((m) => !out.includes(m)));
        }
        return out;
    };
    return { ...def, middleware: splice(def.middleware), middlewareResolved: splice(def.middlewareResolved) };
}

export { flushRouteCache, setPackageRouteSource };
