/**
 * HandleInertiaRequests::share (app/Http/Middleware/HandleInertiaRequests.php:59-161):
 * the props every Inertia page gets, with the same keys. Eager values are plain,
 * lazy ones are functions (resolved only when the page is built, and only when
 * asked for on partial reloads), `errors` is always included.
 *
 *   shareInertia(req, await sharedProps(req));   // HandleInertiaRequests does this
 *
 * Every key reads its PHP source: DashboardTheme::shared, SetupGuide::sidebar,
 * GitHubAppSetupController::canManage, Extensions::navFor/settingsFor/upgradeFor/adminNavFor
 * and CustomDomains::dashboardHostFor (workspace hosts).
 */
import fs from 'node:fs';
import { Auth } from '@/server/auth';
import { can } from '@/server/auth/gate';
import { db } from '@/server/db';
import { config } from '@/server/laravel/config';
import { decryptString } from '@/server/laravel/encrypter';
import { basePath } from '@/server/laravel/paths';
import { getLocale } from '@/server/laravel/translator';
import { PanelReleases } from '@/server/mcp/Install/PanelReleases';
import { Edition } from '@/server/support/Edition';
import { Dashboard } from '@/server/support/Workspaces/Dashboard';
import { DashboardRail } from '@/server/support/Workspaces/DashboardRail';
import { rolePermissions, roleOf } from '@/server/policies/workspaceAccess';
import { CustomDomains } from '@/server/support/Domains/CustomDomains';
import { extensions as packageExtensions } from '@/server/support/Extensions/Extensions';
import { MobileLayout } from '@/server/support/Mobile/MobileLayout';
import { SetupGuide } from '@/server/support/SetupGuide';
import { dashboardTheme } from '@/server/support/Theme/DashboardTheme';
import { canManage as canManageGitHubApp } from './controllers/GitHubAppSetupController';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { sharedPropsFor } from './extensionHooks';
import { Impersonation } from './impersonation';
import { Inertia, type Props } from './inertia';
import { hasRoute, route } from './router';
import { isWorkspaceRoute } from './workspaceRoutes';
import { staffTwoFactorMissing } from './middleware/app/AccountGuard';
import { hasVerifiedEmail } from './middleware/framework/auth';
import type { Request } from './Request';
import type { Model } from '@/server/orm/Model';

type AnyModel = Model & Record<string, unknown>;

const rtrimSlash = (s: string) => s.replace(/\/+$/, '');

function filled(v: unknown): boolean {
    return v !== null && v !== undefined && !(typeof v === 'string' && v.trim() === '') && !(Array.isArray(v) && v.length === 0);
}

/** Inertia's resolveValidationErrors: first message per field; X-Inertia-Error-Bag picks the bag. */
export function resolveValidationErrors(req: Request): Record<string, unknown> {
    if (!req.hasSession() || !req.session().has('errors')) return {};
    const bags = req.session().get<Record<string, Record<string, string[] | string>>>('errors', {});
    const first = (bag: Record<string, string[] | string>) => Object.fromEntries(Object.entries(bag ?? {}).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v]));
    const mapped = Object.fromEntries(Object.entries(bags).map(([name, bag]) => [name, first(bag)]));
    const header = req.header('x-inertia-error-bag');
    if ('default' in mapped && header) return { [header]: mapped.default };
    if ('default' in mapped) return mapped.default as Record<string, unknown>;
    return mapped;
}

/** HandleInertiaRequests::siteOrigin. */
export function siteOrigin(req: Request): string {
    const site = rtrimSlash(String(config('app.url') ?? ''));
    const domain = String(config('app.domain') ?? '');
    const host = req.host();
    if (domain === '' || (host !== domain && !host.endsWith('.' + domain))) return site;
    let scheme = 'https';
    try {
        scheme = new URL(site).protocol.replace(':', '') || 'https';
    } catch {
        // keep https
    }
    return `${scheme}://${req.httpHost()}`;
}

/** `$x instanceof Workspace` for a route parameter. */
function isWorkspaceModel(ws: unknown): boolean {
    return !!ws && typeof ws === 'object' && typeof (ws as AnyModel).getAttribute === 'function' && (ws.constructor as { phpClass?: string }).phpClass === 'App\\Models\\Workspace';
}

/** The workspace of a workspace page (HandleInertiaRequests::workspacePage). */
function workspacePage(req: Request): AnyModel | null {
    if (!isWorkspaceRoute(req.route?.def)) return null;
    const ws = req.routeParameter<unknown>('workspace', null);
    return ws && typeof ws === 'object' && typeof (ws as AnyModel).getAttribute === 'function' ? (ws as AnyModel) : null;
}

/** Brand::shared(). */
export function brandShared(): Record<string, string | null> {
    const f = (key: string) => {
        const v = config(`serveros.brand.${key}`);
        return typeof v === 'string' && v.trim() !== '' ? v.trim() : null;
    };
    return { company: f('company'), terms: f('terms_url'), privacy: f('privacy_url'), source: f('source_url'), discord: f('discord_url') };
}

/** DocsUrl::home(). */
export function docsHome(): string {
    return hasRoute('docs.index') ? rtrimSlash(route('docs.index')) : 'https://docs.serveros.com';
}

/** GitHubApp::enabled(): env app, or on self-hosted the one saved in Settings. */
export async function githubAppEnabled(): Promise<boolean> {
    const keys = ['id', 'slug', 'client_id', 'client_secret', 'private_key'];
    if (filled(config('services.github_app.id')) || !Edition.selfHosted()) {
        return keys.every((k) => filled(config(`services.github_app.${k}`)));
    }
    try {
        const row = (await db().selectFrom('github_app_settings').selectAll().orderBy('id', 'desc').executeTakeFirst()) as Record<string, unknown> | undefined;
        if (!row) return false;
        const dec = (v: unknown) => {
            try {
                return typeof v === 'string' && v !== '' ? decryptString(v) : null;
            } catch {
                return null;
            }
        };
        return [row.app_id, row.slug, row.client_id, dec(row.client_secret), dec(row.private_key)].every(filled);
    } catch {
        return false;
    }
}

/** InstallPing::version(): the VERSION file, else 'dev'. */
export function panelVersion(): string {
    const file = String(config('serveros.updates.version_file', basePath('VERSION')) ?? basePath('VERSION'));
    try {
        const v = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim() : '';
        return v !== '' ? v.slice(0, 40) : 'dev';
    } catch {
        return 'dev';
    }
}

/** $user->workspaces()->orderBy('name') as the switcher's list. */
async function workspacesFor(user: AnyModel): Promise<Record<string, unknown>[]> {
    const rows = (await db()
        .selectFrom('workspaces')
        .innerJoin('user_workspace', 'user_workspace.workspace_id', 'workspaces.id')
        .select(['workspaces.id', 'workspaces.name', 'workspaces.slug', 'workspaces.logo_path', 'user_workspace.pinned_at'])
        .where('user_workspace.user_id', '=', user.getKey() as number)
        .orderBy('workspaces.name')
        .execute()) as { id: number; name: string; slug: string; logo_path: string | null; pinned_at: string | null }[];
    const storageUrl = rtrimSlash(String(config('filesystems.disks.public.url', rtrimSlash(String(config('app.url') ?? 'http://localhost')) + '/storage')));
    // Workspace::host(): CustomDomains::dashboardHostFor (one memoised map read per request).
    const domains = await CustomDomains.map().catch(() => null);
    return rows.map((w) => ({
        id: w.id,
        name: w.name,
        slug: w.slug,
        host: domains?.slugs[w.slug] ?? Dashboard.host(),
        url: rtrimSlash(route('workspace.home', { workspace: w.slug })),
        switchUrl: route('workspace.switch', { workspace: w.slug }),
        logoUrl: w.logo_path === null ? null : `${storageUrl}/${w.logo_path.replace(/^\/+/, '')}`,
        pinnedAt: w.pinned_at === null ? null : String(w.pinned_at),
    }));
}

/** The shared props for this request. */
export async function sharedProps(req: Request): Promise<Props> {
    const user = () => req.user<AnyModel>();
    // SetupGuide::sidebar, built once for both setupGuide and setupStepsLeft.
    let setup: Promise<{ guide: unknown; left: number } | null> | null = null;
    const setupGuide = () => {
        const ws = req.routeParameter<unknown>('workspace', null);
        const u = user();
        if (!req.routeIs('workspace.*') || !isWorkspaceModel(ws) || u === null) return Promise.resolve(null);
        return (setup ??= SetupGuide.sidebar(ws as unknown as Workspace, u as unknown as User));
    };
    const appUrl = rtrimSlash(String(config('app.url') ?? ''));
    const shared: Props = {
        errors: Inertia.always(resolveValidationErrors(req)),
        name: config('app.name'),
        celebrate: () =>
            req.routeIs('workspace.*') && !req.routeIs('workspace.welcome.*') && hasVerifiedEmail(user()) ? Boolean(req.session().pull('celebrate_trial', false)) : false,
        appUrl,
        // Where the restarting screen runs: self-hosted panels only.
        selfHostedEdition: Edition.selfHosted(),
        changelogLinks: Edition.selfHosted()
            ? { page: `${PanelReleases.PAGE}/latest`, feed: `${PanelReleases.PAGE}.atom` }
            : { page: `${appUrl}/changelog`, feed: `${appUrl}/changelog/rss` },
        dashboardUrl: Dashboard.root(),
        siteOrigin: siteOrigin(req),
        openSource: Boolean(config('serveros.open_source', true)),
        statusUrl: filled(config('serveros.status_page')) ? `https://status.${String(config('app.domain'))}` : null,
        brand: brandShared(),
        docsUrl: docsHome(),
        feedbackUrl: hasRoute('feedback.index') ? rtrimSlash(route('feedback.index')) : null,
        auth: { user: user() },
        workspaces: async () => {
            const u = user();
            return u ? workspacesFor(u) : [];
        },
        extensions: async () => {
            const ws = workspacePage(req);
            if (ws === null) return null;
            const ext = packageExtensions();
            const u = user() as User | null;
            return { nav: await ext.navFor(ws as unknown as Workspace, u), settings: await ext.settingsFor(ws as unknown as Workspace, u) };
        },
        upgrade: () => {
            const ws = workspacePage(req);
            return ws === null ? null : packageExtensions().upgradeFor(ws as unknown as Workspace);
        },
        workspaceBase: () => {
            const ws = workspacePage(req);
            return ws === null ? null : req.attributes.has('custom_domain') ? '' : '/' + String(ws.getAttribute('slug'));
        },
        workspaceAccess: async () => {
            const ws = req.routeParameter<unknown>('workspace', null);
            const u = user();
            if (!u || !ws || typeof ws !== 'object' || typeof (ws as AnyModel).getAttribute !== 'function') return null;
            const role = await roleOf(ws as AnyModel, u);
            return role === null ? null : { role, permissions: rolePermissions(role) };
        },
        viewingAs: async () => {
            const u = user();
            if (!Impersonation.active(req) || !u) return null;
            const admin = await Impersonation.impersonator(req);
            return { name: u.getAttribute('name'), email: u.getAttribute('email'), admin: admin ? admin.getAttribute('name') : null };
        },
        workspaceTheme: () => {
            const ws = workspacePage(req);
            const u = user() as User | null;
            return ws === null || u === null ? null : dashboardTheme().shared(ws as unknown as Workspace, u, req);
        },
        rail: () => {
            const ws = req.routeParameter<unknown>('workspace', null);
            return DashboardRail.for(req, isWorkspaceModel(ws) ? (ws as Workspace) : null);
        },
        setupGuide: async () => (await setupGuide())?.guide ?? null,
        setupStepsLeft: async () => (await setupGuide())?.left ?? null,
        locale: getLocale(),
        locales: config('app.locales'),
        githubApp: await githubAppEnabled(),
        githubAppSetup: async () => {
            const ws = req.routeParameter<unknown>('workspace', null);
            return req.routeIs('workspace.*') && isWorkspaceModel(ws) && (await canManageGitHubApp(user() as User | null, ws as unknown as Workspace));
        },
        agentsPreview: Boolean(config('serveros.agents', false)),
        mobileLayout: () => MobileLayout.enabled(user() as User | null),
        panelVersion: () => (user() === null ? null : panelVersion()),
        sidebarOpen: req.cookie('sidebar_state') === null || req.cookie('sidebar_state') === 'true',
        staff: async () => ({
            admin: (await can(user(), 'viewAdmin')) || staffTwoFactorMissing(user()),
            sales: (await can(user(), 'viewSales')) && hasRoute('admin.sales.index'),
        }),
        ...(req.routeIs('admin.*') ? { adminNav: () => packageExtensions().adminNavFor(user() as User | null) } : {}),
    };
    const extra = await sharedPropsFor(req);
    for (const [k, v] of Object.entries(extra)) if (!(k in shared)) shared[k] = v;
    if (Edition.selfHosted() && !('changelog' in shared)) {
        shared.changelog = async () => {
            if (!user()) return null;
            const { PanelUpdates } = await import('@/server/support/Updates/PanelUpdates');
            const latest = await PanelUpdates.whatsNew();
            return latest.length ? { unread: 0, latest } : null;
        };
    }
    return shared;
}

/** The signed-in user right now (for requirePage). */
export function currentUser<T = AnyModel>(): T | null {
    return Auth.user<T>();
}
