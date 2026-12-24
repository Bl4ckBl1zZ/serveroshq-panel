/**
 * App\Support\Extensions\Extensions (app/Support/Extensions/Extensions.php): the plugin seam
 * packages register into. A container singleton (key below), so tests get a fresh one each
 * case; the panel's own registrations (AdminPages, CommunityLicense) run when it is made, as
 * AppServiceProvider::boot does:
 *
 *   extensions().addSignInHooks(new (class extends SignInHooks {
 *       override signingOut() { return 'https://idp.example/logout'; }
 *   })());
 *   extensions().routes(Extensions.WORKSPACE, (r) => r.get('ledger', handler).name('workspace.ledger'));
 *   extensions().reloadRoutes();   // Laravel reloading routes/*.php
 *
 * Middleware slots take a middleware function or a registered name (`registerMiddleware`).
 */
import fs from 'node:fs';
import path from 'node:path';
import { app } from '@/server/laravel/container';
import { config, fillEmptyConfig, isConfigLoaded, mergeConfigDefaults } from '@/server/laravel/config';
import type { CommandModule } from '@/server/console/Command';
import type { Schedule } from '@/server/console/schedule';
import type { LaravelMigration } from '@/server/db/laravelMigrations';
import { setExtensionsResolver } from './bridge';
import { basePath } from '@/server/laravel/paths';
import { registerMiddleware, namedMiddleware } from '@/server/http/extensionHooks';
import type { Request } from '@/server/http/Request';
import type { HttpResponse, ResponseLike } from '@/server/http/responses';
import type { Middleware, RouteDef } from '@/server/http/types';
import { report } from '@/server/log';
import type { McpContext } from '@/server/mcp/McpContext';
import type { Tool } from '@/server/mcp/Tool';
import type { OAuthAudience } from '@/server/support/Mcp/OAuthAudience';
import { WorkspaceAudience } from '@/server/support/Mcp/WorkspaceAudience';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { InvalidArgumentException } from '@/server/models/exceptions';
import type { Model } from '@/server/orm/Model';
import type { LoadBalancerDriver } from '@/server/support/Deploys/LoadBalancing/LoadBalancerDriver';
import type { SetupProfile } from '@/server/support/Servers/SetupProfile';
import { AdminPages } from '@/server/support/Admin/AdminPages';
import { CommunityLicense } from '@/server/support/Licensing/CommunityLicense';
import { registerScim } from '@/server/scim/ScimServiceProvider';
import { AdminNavItem } from './AdminNavItem';
import type { NavItem } from './NavItem';
import type { SettingsItem } from './SettingsItem';
import type { UpgradeLink } from './UpgradeLink';
import type { MarketingSite } from './MarketingSite';
import { assertRouteSlot, compileSlotRoutes, flushRouteCache, setPackageRouteSource, withWorkspaceMiddleware, type RouteSlotRegister } from './routeSlots';

/** App\Support\Extensions\SignInHooks: a package's say in signing in and out. */
export abstract class SignInHooks {
    /** Route name -> sign-in method, for routes the package signs people in on. */
    signInRoutes(): Record<string, string> {
        return {};
    }
    /** A message to turn a Google/GitHub sign-in away with, or null. */
    refuseSocialSignIn(_req: Request, _user: User | null, _email: string): string | null | Promise<string | null> {
        return null;
    }
    signedIn(_req: Request, _user: User, _method: string): void | Promise<void> {}
    challenged(_req: Request): void | Promise<void> {}
    /** Where to send the person after signing out (their identity provider), or null. */
    signingOut(_req: Request): string | null | Promise<string | null> {
        return null;
    }
    meetsTwoFactor(_workspace: Workspace, _user: User, _req: Request): boolean | Promise<boolean> {
        return false;
    }
    /**
     * Why this sign-in isn't enough to act in the workspace, in words for the person. With no request, the question
     * is about a key or token used for them: could they get in at all?
     */
    refuseWorkspace(_workspace: Workspace, _user: User, _req: Request | null): string | null | Promise<string | null> {
        return null;
    }
    handoff(_req: Request): Record<string, unknown> | Promise<Record<string, unknown>> {
        return {};
    }
    receiveHandoff(_req: Request, _carried: Record<string, unknown>, _user: User): void | Promise<void> {}
}

/** App\Support\Extensions\SignUpHooks. */
export abstract class SignUpHooks {
    signedUp(_req: Request, _user: User): void | Promise<void> {}
    source(_user: User): string | null | Promise<string | null> {
        return null;
    }
}

export type PagePropsCallback = (req: Request, workspace: Workspace | null) => Record<string, unknown> | Promise<Record<string, unknown>>;

export type ExceptionRenderer = (e: unknown, req: Request) => ResponseLike | HttpResponse | null | undefined | Promise<ResponseLike | HttpResponse | null | undefined>;
export type ToolGuard = (tool: Tool, context: McpContext) => string | null | Promise<string | null>;

/** The install ping's own fields (InstallPing::FIELDS / PACKAGE_FIELDS; kept here so this module stays light). */
const INSTALL_PING_FIELDS = ['install_id', 'version', 'edition', 'licensed', 'workspaces', 'users', 'machines', 'active_machines', 'apps'];
const INSTALL_PING_PACKAGE_FIELDS = ['licensed'];

let anonymousMiddleware = 0;

export class Extensions {
    static phpClass = 'App\\Support\\Extensions\\Extensions';

    static readonly WEB = 'web';
    static readonly WORKSPACE = 'workspace';
    static readonly API = 'api';
    static readonly ADMIN = 'admin';
    static readonly SIGN_IN = 'sign-in';
    static readonly MCP = 'mcp';
    static readonly WORKSPACE_SIGN_IN = 'workspace-sign-in';
    static readonly PASSWORD_SIGN_IN = 'password-sign-in';
    static readonly SUBDOMAINS = 'subdomains';
    static readonly WEB_END = 'web-end';

    /**
     * Extensions::pageEntry: the file a page preloads from, the panel's own or else the first
     * package's that has it (paths relative to the repo root, as in PHP).
     */
    static pageEntry(component: string, folder: 'pages' | 'marketing/pages', extension: string): string {
        const own = `resources/js/${folder}/${component}.${extension}`;
        if (isFile(basePath(own))) return own;
        const vendor = basePath('vendor/serveroshq');
        let packages: string[] = [];
        try {
            packages = fs.readdirSync(vendor).sort();
        } catch {
            packages = [];
        }
        for (const pkg of packages) {
            const rel = `vendor/serveroshq/${pkg}/resources/js/${folder}/${component}.${extension}`;
            if (isFile(basePath(rel))) return rel.split(path.sep).join('/');
        }
        return own;
    }

    // ------------------------------------------------------------ route slots

    private routeSlots = new Map<string, RouteSlotRegister[]>();

    /** Extensions::routes: add routes to one of the panel's slots (see routeSlots.ts). */
    routes(slot: string, register: RouteSlotRegister): void {
        assertRouteSlot(slot);
        this.routeSlots.set(slot, [...(this.routeSlots.get(slot) ?? []), register]);
    }

    /** The slots' registrations (Extensions::loadRoutes reads them while routes load). */
    routeRegistrations(): Map<string, RouteSlotRegister[]> {
        return this.routeSlots;
    }

    /**
     * Reload the routes with what packages registered: Laravel's `Route::...->group(base_path('routes/web.php'))`
     * again. The router reads the bound instance's slots and middleware every time routes compile.
     */
    reloadRoutes(): void {
        installPackageRoutes();
    }

    // ------------------------------------------------------------ middleware slots

    private middlewareSlots = new Map<string, string[]>();

    /** Extensions::addMiddleware: a middleware function, or the name it was registered under. */
    addMiddleware(slot: string, middleware: string | Middleware): void {
        if (![Extensions.WEB, Extensions.WEB_END, Extensions.WORKSPACE, Extensions.WORKSPACE_SIGN_IN, Extensions.PASSWORD_SIGN_IN].includes(slot)) {
            throw new InvalidArgumentException(`There's no middleware slot called ${slot}.`);
        }
        let name: string;
        if (typeof middleware === 'string') {
            name = middleware;
        } else {
            name = (middleware as Middleware & { phpClass?: string }).phpClass ?? (middleware.name !== '' ? middleware.name : `package-middleware-${++anonymousMiddleware}`);
            if (namedMiddleware(name) !== middleware) {
                if (namedMiddleware(name) !== undefined) name = `${name}#${++anonymousMiddleware}`;
                registerMiddleware(name, middleware);
            }
        }
        this.middlewareSlots.set(slot, [...(this.middlewareSlots.get(slot) ?? []), name]);
    }

    /** Extensions::middleware(slot): the names, in the order they were added. */
    middleware(slot: string): string[] {
        return this.middlewareSlots.get(slot) ?? [];
    }

    // ------------------------------------------------------------ OAuth audiences

    private oauthAudienceList = new Map<string, OAuthAudience>();
    private workspaceAudienceInstance: WorkspaceAudience | null = null;

    addOAuthAudience(audience: OAuthAudience): void {
        if (audience.key() === this.workspaceAudience().key()) {
            throw new InvalidArgumentException(`${audience.key()} is the panel's own OAuth audience.`);
        }
        this.oauthAudienceList.set(audience.key(), audience);
    }

    oauthAudiences(): Record<string, OAuthAudience> {
        return { [this.workspaceAudience().key()]: this.workspaceAudience(), ...Object.fromEntries(this.oauthAudienceList) };
    }

    oauthAudience(key: string): OAuthAudience | null {
        return this.oauthAudiences()[key] ?? null;
    }

    private workspaceAudience(): WorkspaceAudience {
        return (this.workspaceAudienceInstance ??= new WorkspaceAudience());
    }

    // ------------------------------------------------------------ account routes, shared props, off-limits routes

    private accountRouteList: string[] = [];

    addAccountRoutes(routeNames: string[]): void {
        this.accountRouteList = [...new Set([...this.accountRouteList, ...routeNames])];
    }

    accountRoutes(): string[] {
        return this.accountRouteList;
    }

    private sharedPropList: ((req: Request) => Record<string, unknown> | Promise<Record<string, unknown>>)[] = [];

    addSharedProps(props: (req: Request) => Record<string, unknown> | Promise<Record<string, unknown>>): void {
        this.sharedPropList.push(props);
    }

    /**
     * Two extensions can share the same prop. The later one's value is used, but
     * when both give it lazily (a function), one that comes to null leaves the
     * earlier one's in place: a notice one of them has nothing to say for
     * doesn't hide the other's.
     */
    async sharedPropsFor(req: Request): Promise<Record<string, unknown>> {
        const props: Record<string, unknown> = {};
        for (const add of this.sharedPropList) {
            for (const [key, value] of Object.entries(await add(req))) {
                const earlier = props[key];
                props[key] = typeof earlier === 'function' && typeof value === 'function' ? async () => (await value()) ?? (await earlier()) : value;
            }
        }
        return props;
    }

    private offLimits: Record<string, string> = {};

    offLimitsWhileViewingAs(routes: string[], message: string): void {
        for (const route of routes) this.offLimits[route] = message;
    }

    offLimitsMessage(route: string | null): string | null {
        return route === null ? null : (this.offLimits[route] ?? null);
    }

    // ------------------------------------------------------------ marketing site

    private marketing: MarketingSite | null = null;

    setMarketingSite(site: MarketingSite): void {
        this.marketing = site;
    }

    marketingSite(): MarketingSite | null {
        return this.marketing;
    }

    // ------------------------------------------------------------ exception renderers

    private exceptionRenderers: ExceptionRenderer[] = [];

    /** Set on a request whose error an extension answered itself. */
    static readonly RENDERED = 'extension_rendered_error';

    addExceptionRenderer(render: ExceptionRenderer): void {
        this.exceptionRenderers.push(render);
    }

    async renderException(e: unknown, req: Request): Promise<ResponseLike | HttpResponse | null> {
        for (const render of this.exceptionRenderers) {
            const response = await render(e, req);
            if (response !== null && response !== undefined) {
                // The extension's answer is the whole page: ErrorPage leaves it as it is.
                req.attributes.set(Extensions.RENDERED, true);

                return response;
            }
        }
        return null;
    }

    // ------------------------------------------------------------ install stats, powered-by link, account events

    private installStatList = new Map<string, () => number | boolean | Promise<number | boolean>>();

    addInstallStat(name: string, value: () => number | boolean | Promise<number | boolean>): void {
        if (!/^[a-z][a-z0-9_]{0,39}$/.test(name)) {
            throw new InvalidArgumentException(`An install stat's name is snake_case, like licensed: ${name} isn't.`);
        }
        if (INSTALL_PING_FIELDS.includes(name) && !INSTALL_PING_PACKAGE_FIELDS.includes(name)) {
            throw new InvalidArgumentException(`${name} is one of the install ping's own fields.`);
        }
        this.installStatList.set(name, value);
    }

    async installStats(): Promise<Record<string, number | boolean>> {
        const stats: Record<string, number | boolean> = {};
        for (const [name, value] of this.installStatList) {
            let answer: unknown;
            try {
                answer = await value();
            } catch (e) {
                report(e);
                continue;
            }
            if (typeof answer === 'boolean' || (typeof answer === 'number' && Number.isInteger(answer) && answer >= 0)) stats[name] = answer;
        }
        return stats;
    }

    private poweredBy: ((workspace: Workspace) => string) | null = null;

    setPoweredByLink(url: (workspace: Workspace) => string): void {
        this.poweredBy = url;
    }

    poweredByUrl(workspace: Workspace): string {
        return this.poweredBy !== null ? this.poweredBy(workspace) : `${String(config('app.url') ?? '').replace(/\/+$/, '')}/`;
    }

    private accountEventTexts: Record<string, string> = {};

    addAccountEvent(event: string, text: string): void {
        this.accountEventTexts[event] = text;
    }

    accountEventText(event: string): string | null {
        return this.accountEventTexts[event] ?? null;
    }

    // ------------------------------------------------------------ model casts, tool guards, head tags

    private modelCastList: Record<string, Record<string, string>> = {};

    /** Extensions::addModelCasts (Workspace reads them in getCasts(), as its casts() does). */
    addModelCasts(model: string, casts: Record<string, string>): void {
        this.modelCastList[model] = { ...(this.modelCastList[model] ?? {}), ...casts };
    }

    modelCasts(model: string): Record<string, string> {
        return this.modelCastList[model] ?? {};
    }

    private toolGuards: ToolGuard[] = [];

    addToolGuard(guard: ToolGuard): void {
        this.toolGuards.push(guard);
    }

    async toolRefusal(tool: Tool, context: McpContext): Promise<string | null> {
        for (const guard of this.toolGuards) {
            const refusal = await guard(tool, context);
            if (refusal !== null) return refusal;
        }
        return null;
    }

    // ------------------------------------------------------------ Laravel's package tools

    private migrationList: Record<string, LaravelMigration> = {};

    /**
     * loadMigrationsFrom: a package's migrations, by name (`YYYY_MM_DD_HHMMSS_what_it_does`).
     * They run with the panel's, in name order after the baseline, and are recorded in Laravel's
     * `migrations` table, so a migration that already ran under Laravel is not run again and
     * `migrate:rollback` takes a batch back with its down().
     */
    addMigrations(migrations: Record<string, LaravelMigration>): void {
        for (const [name, migration] of Object.entries(migrations)) {
            if (!/^\d{4}_\d{2}_\d{2}_\d{6}_[a-z0-9_]+$/.test(name)) {
                throw new InvalidArgumentException(`A migration's name is YYYY_MM_DD_HHMMSS_what_it_does: ${name} isn't.`);
            }
            if (typeof migration?.up !== 'function' || typeof migration.down !== 'function') {
                throw new InvalidArgumentException(`The migration ${name} needs an up() and a down().`);
            }
            this.migrationList[name] = migration;
        }
    }

    migrations(): Record<string, LaravelMigration> {
        return this.migrationList;
    }

    private configMerges: [string, Record<string, unknown>][] = [];
    private configFills: Record<string, unknown> = {};

    /** mergeConfigFrom: a package's defaults under the panel's `key`, one level deep; the panel's values win. */
    mergeConfig(key: string, values: Record<string, unknown>): void {
        this.configMerges.push([key, values]);
        if (isConfigLoaded()) mergeConfigDefaults(key, values);
    }

    /** Fill neutral config (`mail.support.address`, `daemon.install_script` ...) where the environment left it empty. */
    fillConfig(values: Record<string, unknown>): void {
        Object.assign(this.configFills, values);
        if (isConfigLoaded()) fillEmptyConfig(values);
    }

    /** Apply the packages' config again (config() calls this whenever it builds the config anew). */
    applyConfig(): void {
        for (const [key, values] of this.configMerges) mergeConfigDefaults(key, values);
        fillEmptyConfig(this.configFills);
    }

    private commandList: CommandModule[] = [];

    /** commands(): a package's console commands. A panel command of the same name wins. */
    addCommands(commands: CommandModule[]): void {
        this.commandList.push(...commands);
    }

    commands(): CommandModule[] {
        return this.commandList;
    }

    private scheduleList: ((schedule: Schedule) => void | Promise<void>)[] = [];

    /**
     * callAfterResolving(Schedule::class, ...): add entries to the scheduler, after the panel's.
     * They run in the worker with the same overlap and one-server locks.
     */
    addSchedule(define: (schedule: Schedule) => void | Promise<void>): void {
        this.scheduleList.push(define);
    }

    async defineSchedule(schedule: Schedule): Promise<void> {
        for (const define of this.scheduleList) await define(schedule);
    }

    private translationList: Record<string, Record<string, string>>[] = [];
    private translationCache = new Map<string, Record<string, string>>();

    /**
     * loadJsonTranslationsFrom: a package's `lang/{code}.json` lines, by locale, for `__()`. The
     * panel's line wins when both have a key; a later package wins over an earlier one.
     */
    addJsonTranslations(lines: Record<string, Record<string, string>>): void {
        this.translationList.push(lines);
        this.translationCache.clear();
    }

    /** The packages' JSON lines for a locale. */
    jsonTranslations(locale: string): Record<string, string> {
        let lines = this.translationCache.get(locale);
        if (!lines) {
            lines = Object.assign({}, ...this.translationList.map((list) => list[locale] ?? {})) as Record<string, string>;
            this.translationCache.set(locale, lines);
        }
        return lines;
    }

    private headTagList: ((page: Record<string, unknown>) => string | null)[] = [];

    addHeadTag(tag: (page: Record<string, unknown>) => string | null): void {
        this.headTagList.push(tag);
    }

    /** Extensions::headTags: raw HTML for the page's <head>. */
    headTags(page: Record<string, unknown>): string[] {
        const tags: string[] = [];
        for (const tag of this.headTagList) {
            const html = tag(page);
            if (html !== null && html !== '') tags.push(html);
        }
        return tags;
    }

    private signInHooksList: SignInHooks[] = [];
    private signUpHooksList: SignUpHooks[] = [];
    private pageProps = new Map<string, PagePropsCallback[]>();

    addSignInHooks(hooks: SignInHooks): void {
        this.signInHooksList.push(hooks);
    }

    signInHooks(): SignInHooks[] {
        return this.signInHooksList;
    }

    addSignUpHooks(hooks: SignUpHooks): void {
        this.signUpHooksList.push(hooks);
    }

    signUpHooks(): SignUpHooks[] {
        return this.signUpHooksList;
    }

    async signedUp(req: Request, user: User): Promise<void> {
        for (const hooks of this.signUpHooksList) await hooks.signedUp(req, user);
    }

    async signUpSource(user: User): Promise<string | null> {
        for (const hooks of this.signUpHooksList) {
            const source = await hooks.source(user);
            if (source !== null) return source;
        }
        return null;
    }

    /** Extensions::addPageProps(component, fn). */
    addPageProps(component: string, props: PagePropsCallback): void {
        this.pageProps.set(component, [...(this.pageProps.get(component) ?? []), props]);
    }

    /** Extensions::pagePropsFor(component, request, workspace). */
    async pagePropsFor(component: string, req: Request, workspace: Workspace | null = null): Promise<Record<string, unknown>> {
        let props: Record<string, unknown> = {};
        for (const add of this.pageProps.get(component) ?? []) props = { ...props, ...(await add(req, workspace)) };
        return props;
    }

    // ------------------------------------------------------------ member props (the members page)

    private memberProps: ((workspace: Workspace, userIds: number[]) => Record<number, Record<string, unknown>> | Promise<Record<number, Record<string, unknown>>>)[] = [];

    /** Extensions::addMemberProps(fn(workspace, userIds) => { [userId]: fields }). */
    addMemberProps(props: (workspace: Workspace, userIds: number[]) => Record<number, Record<string, unknown>> | Promise<Record<number, Record<string, unknown>>>): void {
        this.memberProps.push(props);
    }

    /** Extensions::memberPropsFor: each package's extra fields per member, merged. */
    async memberPropsFor(workspace: Workspace, userIds: number[]): Promise<Record<number, Record<string, unknown>>> {
        const props: Record<number, Record<string, unknown>> = {};
        for (const add of this.memberProps) {
            for (const [id, fields] of Object.entries(await add(workspace, userIds))) {
                props[Number(id)] = { ...(props[Number(id)] ?? {}), ...fields };
            }
        }
        return props;
    }

    // ------------------------------------------------------------ sidebar, settings, upgrade, admin nav, main-domain routes

    private navItems = new Map<string, NavItem>();
    private settingsItems = new Map<string, SettingsItem>();
    private upgrade: UpgradeLink | null = null;
    private adminNav = new Map<string, AdminNavItem>();
    private mainDomainRouteList: string[] = [];

    addNavItem(item: NavItem): void {
        this.navItems.set(item.key, item);
    }

    addSettingsItem(item: SettingsItem): void {
        this.settingsItems.set(item.key, item);
    }

    hasSettingsItem(key: string): boolean {
        return this.settingsItems.has(key);
    }

    /** Extensions::navFor: the visible sidebar items, in the order they were added. */
    async navFor(workspace: Workspace, user: User | null): Promise<ReturnType<NavItem['toArray']>[]> {
        const out: ReturnType<NavItem['toArray']>[] = [];
        for (const item of this.navItems.values()) if (await item.visibleTo(workspace, user)) out.push(item.toArray());
        return out;
    }

    /** Extensions::settingsFor. */
    async settingsFor(workspace: Workspace, user: User | null): Promise<ReturnType<SettingsItem['toArray']>[]> {
        const out: ReturnType<SettingsItem['toArray']>[] = [];
        for (const item of this.settingsItems.values()) if (await item.visibleTo(workspace, user)) out.push(item.toArray());
        return out;
    }

    setUpgradeLink(link: UpgradeLink | null): void {
        this.upgrade = link;
    }

    upgradeLink(): UpgradeLink | null {
        return this.upgrade;
    }

    upgradeFor(workspace: Workspace): { href: string; label: string } | null {
        return this.upgrade?.toArray(workspace) ?? null;
    }

    upgradeUrl(workspace: Workspace): string | null {
        return this.upgrade?.url(workspace) ?? null;
    }

    addAdminNavItem(item: AdminNavItem): void {
        this.adminNav.set(item.key, item);
    }

    /** Extensions::adminNavFor: the groups with visible items, arranged. */
    async adminNavFor(user: User | null): Promise<{ key: string; items: ReturnType<AdminNavItem['toArray']>[] }[]> {
        const groups: { key: string; items: ReturnType<AdminNavItem['toArray']>[] }[] = [];
        for (const group of AdminNavItem.GROUPS) {
            const items: AdminNavItem[] = [];
            for (const item of this.adminNav.values()) if (item.group === group && (await item.visibleTo(user))) items.push(item);
            if (items.length > 0) groups.push({ key: group, items: AdminNavItem.arrange(items).map((item) => item.toArray()) });
        }
        return groups;
    }

    /** Route name prefixes whose URLs stay on our domain, never a workspace's custom one. */
    keepOnMainDomain(routeNamePrefixes: string[]): void {
        this.mainDomainRouteList = [...new Set([...this.mainDomainRouteList, ...routeNamePrefixes])];
    }

    mainDomainRoutes(): string[] {
        return this.mainDomainRouteList;
    }

    // ------------------------------------------------------------ audit targets (AdminAction::targets)

    private auditTargetList: Record<string, AuditTarget> = {};

    /** Extensions::addAuditTarget: the short name is stored as target_type, never change it once rows exist. */
    addAuditTarget(type: string, phpClass: string, label: ((target: Model) => string) | null = null): void {
        if (!/^[a-z][a-z0-9_]{0,39}$/.test(type)) {
            throw new InvalidArgumentException(`An audit target's name is snake_case, like blog_post: ${type} isn't.`);
        }
        this.auditTargetList[type] = { class: phpClass, label };
    }

    auditTargets(): Record<string, AuditTarget> {
        return this.auditTargetList;
    }

    // ------------------------------------------------------------ load balancer drivers

    private loadBalancerDriverList: Record<string, LoadBalancerDriver> = {};

    /** Extensions::addLoadBalancerDriver: a package's way of spreading a scaled app's traffic, by its key(). */
    addLoadBalancerDriver(driver: LoadBalancerDriver): void {
        this.loadBalancerDriverList[driver.key()] = driver;
    }

    loadBalancerDrivers(): Record<string, LoadBalancerDriver> {
        return this.loadBalancerDriverList;
    }

    // ------------------------------------------------------------ setup profiles

    private setupProfileList = new Map<string, SetupProfile>();

    /** Extensions::addSetupProfile: something a new cloud server can install on its first start, by its key. */
    addSetupProfile(profile: SetupProfile): void {
        this.setupProfileList.set(profile.key, profile);
    }

    setupProfiles(): Map<string, SetupProfile> {
        return this.setupProfileList;
    }
}

/** A package's audit target: its PHP class name and how to label one. */
export interface AuditTarget {
    class: string;
    label: ((target: Model) => string) | null;
}

function isFile(file: string): boolean {
    try {
        return fs.statSync(file).isFile();
    } catch {
        return false;
    }
}

const KEY = 'App\\Support\\Extensions\\Extensions';

/** What AppServiceProvider::boot registers into the singleton (AdminPages, CommunityLicense), and IdentityServiceProvider's SCIM half. */
const bootCallbacks: ((extensions: Extensions) => void)[] = [(made) => AdminPages.register(made), (made) => CommunityLicense.register(made), (made) => registerScim(made)];

/**
 * Run on every new app(Extensions::class) singleton, like a provider's boot(). One registered
 * after the singleton was made also runs on it at once: the proxy routes a browser's first
 * request (classify, routedUrl) before bootHttp() imports the providers and packages, and
 * Laravel boots every provider before any request either way. The routes compile again, with
 * its middleware slots and routes.
 */
export function onExtensionsBoot(callback: (extensions: Extensions) => void): void {
    bootCallbacks.push(callback);
    if (!app.bound(KEY)) return;
    const made = app.make<Extensions>(KEY);
    callback(made);
    if (isConfigLoaded()) made.applyConfig();
    // The routes may have compiled already, without the middleware and routes it just added.
    flushRouteCache();
}

/** app(Extensions::class). */
export function extensions(): Extensions {
    return app.make<Extensions>(KEY, () => {
        const made = new Extensions();
        for (const boot of bootCallbacks) boot(made);
        // A boot callback may have read config before another one merged into it.
        if (isConfigLoaded()) made.applyConfig();
        return made;
    });
}

setExtensionsResolver(() => (app.bound(KEY) ? app.make<Extensions>(KEY) : null));

/** app()->instance(Extensions::class, $extensions): a test or package swapping in its own. */
export function setExtensions(instance: Extensions): Extensions {
    app.instance(KEY, instance);
    return instance;
}

/** Hand the router the bound instance's slot routes and workspace middleware (routes/web.php). */
export function installPackageRoutes(): void {
    setPackageRouteSource({
        defs: () => compileSlotRoutes(extensions().routeRegistrations()),
        transform: (def: RouteDef) => {
            const ext = extensions();
            if (def.name === 'workspace.settings.license' && def.action === 'App\\Http\\Controllers\\CommunityLicenseController' && !communityLicenseShown(ext)) return null;
            return withWorkspaceMiddleware(def, ext.middleware(Extensions.WORKSPACE_SIGN_IN), ext.middleware(Extensions.WORKSPACE));
        },
    });
}

/** CommunityLicense::shown(), inlined: routes/web.php registers the License page only when it holds. */
function communityLicenseShown(ext: Extensions): boolean {
    return config('serveros.edition') === 'self-hosted' && !ext.hasSettingsItem('license');
}

installPackageRoutes();
