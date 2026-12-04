/**
 * App\Support\Domains\CustomDomains (app/Support/Domains/CustomDomains.php): which
 * hosts are workspaces' own dashboard and status page domains, and URLs on them.
 *
 *   await CustomDomains.resolve('ops.acme.test')   // {workspace, slug, purpose, page, path} | null
 *   await CustomDomains.dashboardHostFor('acme')    // 'ops.acme.test' | null
 *   CustomDomains.loadedDashboardHostFor('acme')    // the same, sync, from this scope's map
 *
 * The map is cached forever under CACHE_KEY (rows PHP can read) and memoised per request
 * (Cache::memo()). Workspace::host()/url() and route() are sync here, so they read the map
 * this scope already loaded: ResolveCustomDomain loads it at the start of every HTTP
 * request; jobs, commands and test code must `await CustomDomains.map()` first.
 *
 * connect/refresh/disconnect go through Cloudflare (`cloudflare()`), or, on a self-hosted
 * install without it (`direct()`), check the DNS themselves (`domainResolver()`).
 */
import { db } from '@/server/db';
import { formatRouteUrlsUsing } from '@/server/http/router';
import { isWorkspaceRoute } from '@/server/http/workspaceRoutes';
import type { RouteDef } from '@/server/http/types';
import { Cache } from '@/server/laravel/cache';
import { config } from '@/server/laravel/config';
import { app } from '@/server/laravel/container';
import { scoped, setScoped, forgetScoped } from '@/server/context';
import { now } from '@/server/laravel/clock';
import { report } from '@/server/log';
import type { Workspace } from '@/server/models/Workspace';
import type { WorkspaceDomain } from '@/server/models/WorkspaceDomain';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { Edition } from '@/server/support/Edition';
import type { DashboardHostResolver } from '@/server/models/seams';
import { extensions } from '@/server/support/Extensions/Extensions';
import { Dashboard } from '@/server/support/Workspaces/Dashboard';
import { Cloudflare, cloudflare } from './Cloudflare';
import { domainResolver } from './DomainResolver';

export const DASHBOARD = 'dashboard';
export const STATUS = 'status';

export interface DomainTarget {
    workspace: number;
    slug: string;
    purpose: string;
    page: string | null;
    path: string | null;
}

export interface DomainMap {
    slugs: Record<string, string>;
    hosts: Record<string, DomainTarget>;
}

const CACHE_KEY = 'workspace-domains:map:v1';
/** The map this scope loaded, for the sync readers. */
const LOADED = 'customDomains.map';
/** The scope's memo was read at this generation. */
const LOADED_GENERATION = 'customDomains.generation';

/**
 * PHP's tests share one app, so a forget() in a request clears the memo the test reads
 * too. Here each request and command has its own scope: a forget() anywhere in this
 * process bumps the generation, and a scope that loaded the map before it reads again
 * (and its sync readers use the newest map loaded since).
 */
let generation = 0;
let latest: { map: DomainMap; generation: number } | null = null;

interface DomainRow {
    workspace_id: number;
    purpose: string;
    hostname: string | null;
    path: string | null;
    status_page_slug: string | null;
    state: string;
}

async function build(): Promise<DomainMap> {
    const slugs: Record<string, string> = {};
    const hosts: Record<string, DomainTarget> = {};
    const domains = (await db()
        .selectFrom('workspace_domains')
        .select(['workspace_id', 'purpose', 'hostname', 'path', 'status_page_slug', 'state'])
        .where((eb) => eb.or([eb('state', '=', 'active'), eb('path', 'is not', null)]))
        .execute()) as DomainRow[];
    const ids = [...new Set(domains.map((d) => d.workspace_id))];
    const workspaces = new Map<number, string>();
    const fleetPages = new Map<number, string>();
    if (ids.length > 0) {
        for (const w of (await db().selectFrom('workspaces').select(['id', 'slug']).where('id', 'in', ids).execute()) as { id: number; slug: string }[]) {
            workspaces.set(Number(w.id), w.slug);
        }
        const pages = (await db().selectFrom('workspace_status_pages').select(['workspace_id', 'slug']).where('workspace_id', 'in', ids).orderBy('id').execute()) as {
            workspace_id: number;
            slug: string;
        }[];
        for (const p of pages) if (!fleetPages.has(Number(p.workspace_id))) fleetPages.set(Number(p.workspace_id), p.slug);
    }

    for (const domain of domains) {
        const slug = workspaces.get(Number(domain.workspace_id));
        if (slug === undefined) continue;
        if (domain.purpose === DASHBOARD && domain.hostname !== null && domain.state === 'active') {
            slugs[slug] = domain.hostname;
            hosts[domain.hostname] = { workspace: Number(domain.workspace_id), slug, purpose: DASHBOARD, page: null, path: null };
        }
    }
    for (const domain of domains.filter((d) => d.purpose === STATUS)) {
        const slug = workspaces.get(Number(domain.workspace_id));
        if (slug === undefined) continue;
        const page = domain.status_page_slug ?? fleetPages.get(Number(domain.workspace_id)) ?? null;
        if (page === null) continue;
        if (domain.hostname !== null && domain.state === 'active') {
            hosts[domain.hostname] = { workspace: Number(domain.workspace_id), slug, purpose: STATUS, page, path: null };
        } else if (domain.hostname === null && domain.path !== null && slugs[slug] !== undefined) {
            hosts[slugs[slug]] = { workspace: Number(domain.workspace_id), slug, purpose: DASHBOARD, page, path: domain.path };
        }
    }
    return { slugs, hosts };
}

export const CustomDomains = {
    phpClass: 'App\\Support\\Domains\\CustomDomains',

    RESERVED_PATHS: [
        'api', 'mcp', 'login', 'logout', 'register', 'settings', 'machines', 'services', 'workflows', 'monitors', 'backups', 'logs',
        'members', 'activity', 'billing', 'oauth', 'admin', 'docs', 'build', 'storage', 'images',
    ],

    /** CustomDomains::map(): cached forever, read once per request. */
    async map(): Promise<DomainMap> {
        const seen = generation;
        if (scoped<number>(LOADED_GENERATION, seen) !== seen) {
            await Cache.memo().forget(CACHE_KEY);
        }
        const map = await Cache.memo().rememberForever<DomainMap>(CACHE_KEY, build);
        const value: DomainMap = { slugs: { ...(map?.slugs ?? {}) }, hosts: { ...(map?.hosts ?? {}) } };
        setScoped(LOADED, value);
        setScoped(LOADED_GENERATION, seen);
        if (seen === generation) latest = { map: value, generation: seen };
        return value;
    },

    /** Loads the map for this scope's sync readers; like PHP's readers, a failure means "no custom domains". */
    async preload(): Promise<void> {
        try {
            await CustomDomains.map();
        } catch {
            // dashboardHostFor()/resolve() swallow Throwable in PHP too.
        }
    },

    async forget(): Promise<void> {
        generation++;
        latest = null;
        forgetScoped(LOADED);
        await Cache.memo().forget(CACHE_KEY);
        // The rest of this request (route(), Workspace.url()) reads the new map, as PHP's next read would.
        await CustomDomains.preload();
    },

    async dashboardHostFor(slug: string): Promise<string | null> {
        try {
            return (await CustomDomains.map()).slugs[slug] ?? null;
        } catch {
            return null;
        }
    },

    /** dashboardHostFor() from the map this scope already loaded (null when it has none). */
    loadedDashboardHostFor(slug: string): string | null {
        const mine = scoped<number>(LOADED_GENERATION) === generation ? scoped<DomainMap>(LOADED) : undefined;
        const map = mine ?? (latest?.generation === generation ? latest.map : scoped<DomainMap>(LOADED));
        return map?.slugs[slug] ?? null;
    },

    async resolve(host: string): Promise<DomainTarget | null> {
        host = host.toLowerCase();
        const ours = config<unknown>('serveros.status_page');
        const domain = config<unknown>('app.domain');
        if (typeof ours === 'string' && ours !== '' && host === `status.${String(domain ?? '')}`) {
            return { workspace: 0, slug: '', purpose: STATUS, page: ours, path: null };
        }
        if (host === '' || host === Dashboard.host() || host.endsWith('.' + String(domain ?? '')) || host === domain) {
            return null;
        }
        try {
            return (await CustomDomains.map()).hosts[host] ?? null;
        } catch {
            return null;
        }
    },

    /**
     * mapRoot + mapPath (URL::formatHostUsing/formatPathUsing): a workspace route's URL on
     * the workspace's own domain, or null to keep the dashboard URL. MCP, API, the domain
     * hand-off and routes a package keeps on the main domain never move.
     */
    mapUrl(path: string, def: RouteDef | null): string | null {
        const name = def?.name ?? '';
        if (!def || !isWorkspaceRoute(def) || ['mcp', 'api.', 'workspace.domains.go', ...extensions().mainDomainRoutes()].some((p) => p !== '' && name.startsWith(p))) {
            return null;
        }
        const p = '/' + path.replace(/^\/+|\/+$/g, '');
        const slug = p.replace(/^\/+/, '').split('/', 1)[0] ?? '';
        const custom = slug === '' ? null : CustomDomains.loadedDashboardHostFor(slug);
        if (custom === null) return null;
        return 'https://' + custom + p.slice(('/' + slug).length);
    },

    /** CustomDomains::hostnameProblem: why a hostname can't be connected, or null. */
    async hostnameProblem(hostname: string): Promise<string | null> {
        const labels = hostname.split('.');
        const ours = String(config('app.domain') ?? '').toLowerCase();
        if (hostname.length > 253 || !/^(?!-)[a-z0-9-]{1,63}(?<!-)(\.(?!-)[a-z0-9-]{1,63}(?<!-))+$/.test(hostname)) return 'That isn’t a domain name, like ops.example.com.';
        if (hostname === ours || hostname.endsWith(`.${ours}`)) return 'That’s one of ours. Use a domain of your own.';
        if (labels.length < 3) return 'Use a subdomain, like ops.' + hostname + '. Root domains can’t point at ServerOS.';
        if (/^\d+$/.test(labels[labels.length - 1])) return 'Use a domain name, not an IP address.';
        if ((await db().selectFrom('workspace_domains').select('id').where('hostname', '=', hostname).executeTakeFirst()) !== undefined) {
            return 'That domain is already connected to a workspace.';
        }
        return null;
    },

    /** Checked by DNS alone, without Cloudflare: a self-hosted install with no Cloudflare set up. */
    direct(): boolean {
        return Edition.selfHosted() && !Cloudflare.enabled();
    },

    /** Where a workspace's own domain should point (its CNAME). */
    target(): string {
        return CustomDomains.direct() ? String(config('app.domain') ?? '').toLowerCase() : Cloudflare.cnameTarget();
    },

    /** CustomDomains::connect(): connect a hostname (or a path, for a status page) for one purpose, replacing the one there was. */
    async connect(workspace: Workspace, purpose: string, hostname: string | null, path: string | null = null, page: string | null = null): Promise<WorkspaceDomain> {
        const { Activity } = await import('@/server/models/Activity');
        const existing = (await workspace.domains().where('purpose', purpose).first()) as WorkspaceDomain | null;

        let result: Record<string, unknown> | null = null;
        if (hostname !== null && !CustomDomains.direct()) {
            result = await cloudflare().create(hostname);
        }
        if (existing !== null) {
            await CustomDomains.disconnect(existing, false);
        }

        const domain = (await workspace.domains().create({
            purpose,
            hostname,
            path,
            status_page_slug: page,
            cloudflare_id: (result?.id as string | undefined) ?? null,
            state: hostname === null ? 'active' : 'pending',
            verified_at: hostname === null ? now() : null,
        })) as WorkspaceDomain;
        if (result !== null) {
            await apply(domain, result);
        } else if (hostname !== null) {
            await checkDns(domain);
        }
        await CustomDomains.forget();
        await Activity.record(workspace, 'domain.add', hostname ?? `/${path}`, null, null, { purpose });

        return domain;
    },

    /** CustomDomains::refresh(): ask again (Cloudflare, or DNS when direct); true when the domain just went live. */
    async refresh(domain: WorkspaceDomain, nudge = false): Promise<boolean> {
        const { Activity } = await import('@/server/models/Activity');
        const was = domain.state;
        if (domain.cloudflare_id === null) {
            if (domain.hostname === null || !CustomDomains.direct()) {
                return false;
            }
            await checkDns(domain);
        } else {
            let result: Record<string, unknown>;
            try {
                const client = cloudflare();
                result = nudge && domain.ssl_state !== 'active' ? await client.recheck(domain.cloudflare_id) : await client.get(domain.cloudflare_id);
            } catch (e) {
                if (!(e instanceof RuntimeException)) throw e;
                await domain.forceFill({ checked_at: now(), error: e.message }).save();

                return false;
            }
            await apply(domain, result);
        }

        const became = was !== 'active' && domain.active();
        if (became || was !== domain.state) {
            await CustomDomains.forget();
        }
        if (became) {
            await Activity.system(domain.workspace_id, 'domain.active', String(domain.hostname ?? ''));
        }

        return became;
    },

    /** CustomDomains::disconnect(): take the hostname off Cloudflare and forget the domain. */
    async disconnect(domain: WorkspaceDomain, record = true): Promise<void> {
        const { Activity } = await import('@/server/models/Activity');
        if (domain.cloudflare_id !== null) {
            try {
                await cloudflare().delete(domain.cloudflare_id);
            } catch (e) {
                if (!(e instanceof RuntimeException)) throw e;
                report(e);
            }
        }
        await domain.delete();
        await CustomDomains.forget();
        if (record) {
            await Activity.record(domain.workspace_id, 'domain.remove', domain.hostname ?? `/${domain.path}`, null, null, { purpose: domain.purpose });
        }
    },
};

/** Whether a hostname points here, checked by DNS (direct installs). */
async function checkDns(domain: WorkspaceDomain): Promise<void> {
    const resolver = domainResolver();
    const hostname = String(domain.hostname ?? '');
    const target = CustomDomains.target();
    const ours = target === '' ? [] : await resolver.addresses(target);
    const found = await resolver.addresses(hostname);
    const active = (await resolver.cname(hostname)) === target || (ours.length > 0 && found.some((ip) => ours.includes(ip)));

    await domain
        .forceFill({
            state: active ? 'active' : 'pending',
            ssl_state: null,
            verification: active ? null : { records: [{ type: 'CNAME', name: hostname, value: target }] },
            error: active
                ? null
                : found.length === 0
                  ? 'It doesn’t point anywhere yet.'
                  : 'It points at ' + found.join(', ') + ', not at this panel' + (ours.length === 0 ? '' : ' (' + ours.join(', ') + ')') + '.',
            verified_at: active ? (domain.verified_at ?? now()) : null,
            checked_at: now(),
        })
        .save();
}

/** What Cloudflare said about a custom hostname, onto the domain. */
async function apply(domain: WorkspaceDomain, result: Record<string, unknown>): Promise<void> {
    const ssl = (result.ssl ?? {}) as Record<string, unknown>;
    const status = String(result.status ?? 'pending');
    const sslStatus = String(ssl.status ?? 'initializing');
    const active = status === 'active' && sslStatus === 'active';
    const failed = ['blocked', 'moved', 'deleted'].includes(status) || ['validation_timed_out', 'issuance_timed_out', 'deployment_timed_out', 'deleted'].includes(sslStatus);

    const records: Record<string, unknown>[] = [{ type: 'CNAME', name: domain.hostname, value: Cloudflare.cnameTarget() }];
    const ownership = result.ownership_verification as Record<string, unknown> | null | undefined;
    if (!active && ownership !== null && typeof ownership === 'object' && !Array.isArray(ownership) && ownership.name != null && ownership.value != null && status !== 'active') {
        records.push({ type: String(ownership.type ?? 'TXT').toUpperCase(), name: ownership.name, value: ownership.value });
    }
    const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : value === null || value === undefined ? [] : typeof value === 'object' ? Object.values(value) : [value]);
    const messages: string[] = [];
    for (const e of [...list(result.verification_errors), ...list(ssl.validation_errors).map((v) => (v !== null && typeof v === 'object' ? (v as Record<string, unknown>).message : undefined))]) {
        if (typeof e === 'string' && e !== '' && !messages.includes(e)) messages.push(e);
    }
    const errors = messages.join(' ');

    await domain
        .forceFill({
            state: active ? 'active' : failed ? 'failed' : 'pending',
            ssl_state: sslStatus,
            verification: active ? null : { records },
            error: errors === '' ? null : [...errors].slice(0, 1000).join(''),
            verified_at: active ? (domain.verified_at ?? now()) : null,
            checked_at: now(),
        })
        .save();
}

// AppServiceProvider: URL::formatHostUsing/formatPathUsing, and the models' seam.
formatRouteUrlsUsing((path, def) => CustomDomains.mapUrl(path, def));
app.singleton<DashboardHostResolver>('customDomains.dashboardHostFor', () => (slug: string) => CustomDomains.loadedDashboardHostFor(slug));
