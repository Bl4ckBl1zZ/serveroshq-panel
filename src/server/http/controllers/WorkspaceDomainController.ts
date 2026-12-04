/**
 * App\Http\Controllers\WorkspaceDomainController (app/Http/Controllers/WorkspaceDomainController.php):
 * a workspace's own domains for its dashboard and status page, the hand-off that signs
 * people in there, and the check Caddy makes before getting a certificate.
 *
 *   show       GET     {workspace}/settings/domains                 workspace.settings.domains          (workspace/settings/Domains)
 *   store      POST    {workspace}/settings/domains                 workspace.settings.domains.store    #[Audited]
 *   check      POST    {workspace}/settings/domains/{domain}/check  workspace.settings.domains.check    #[Audited]
 *   destroy    DELETE  {workspace}/settings/domains/{domain}        workspace.settings.domains.destroy  #[Audited]
 *   go         GET     {workspace}/domains/go                       workspace.domains.go
 *   handoff    GET     _domain/handoff/{token}                      domains.handoff
 *   tlsCheck   GET     api/internal/tls-check                       domains.tls-check
 */
import crypto from 'node:crypto';
import { Auth } from '@/server/auth';
import { Gate } from '@/server/auth/gate';
import { WorkspacePermission } from '@/server/enums/WorkspacePermission';
import { Cache } from '@/server/laravel/cache';
import { config } from '@/server/laravel/config';
import { now } from '@/server/laravel/clock';
import { Str } from '@/server/laravel/str';
import { Rule, ValidationException } from '@/server/laravel/validation';
import type { Machine } from '@/server/models/Machine';
import type { StatusPage } from '@/server/models/StatusPage';
import { User } from '@/server/models/User';
import { Workspace } from '@/server/models/Workspace';
import { WorkspaceDomain } from '@/server/models/WorkspaceDomain';
import type { WorkspaceStatusPage } from '@/server/models/WorkspaceStatusPage';
import { Audited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { GoogleTeamAccess } from '@/server/support/Auth/GoogleTeamAccess';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { DocsUrl } from '@/server/support/Docs/DocsUrl';
import { Cloudflare } from '@/server/support/Domains/Cloudflare';
import { CustomDomains } from '@/server/support/Domains/CustomDomains';
import { Edition } from '@/server/support/Edition';
import { extensions } from '@/server/support/Extensions/Extensions';
import { Dashboard } from '@/server/support/Workspaces/Dashboard';
import { WorkspaceSlugs } from '@/server/support/WorkspaceSlugs';
import { Inertia, inertia } from '../inertia';
import { back, redirect } from '../redirect';
import { abortUnless, response } from '../responses';
import { route } from '../router';
import type { Handler } from '../types';

export const audit: ControllerAudit = { store: Audited, check: Audited, destroy: Audited };

const HANDOFF_SECONDS = 60;

export const show: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    for (const pending of (await workspace.domains().where('state', 'pending').get()) as WorkspaceDomain[]) {
        if (pending.checked_at === null || pending.checked_at.lt(now().subSeconds(15))) {
            await CustomDomains.refresh(pending);
        }
    }
    const rows = new Map<string, WorkspaceDomain>();
    for (const domain of (await workspace.domains().get()) as WorkspaceDomain[]) rows.set(domain.purpose, domain);
    const fleet = (await workspace.fleetStatusPage().first()) as WorkspaceStatusPage | null;

    const statusPages: Record<string, unknown>[] = [];
    if (fleet !== null) {
        statusPages.push({
            slug: fleet.slug,
            name: 'Fleet page (' + (fleet.title || workspace.name) + ')',
            live: await fleet.live(),
            fleet: true,
            public: Boolean(fleet.public),
            settingsUrl: route('workspace.settings.status-page', { workspace: workspace.slug }),
        });
    }
    for (const machine of (await workspace.machines().with('statusPage').get()) as Machine[]) {
        const page = await machine.related<StatusPage | null>('statusPage');
        if (page === null || page === undefined) continue;
        statusPages.push({
            slug: page.slug,
            name: page.title || machine.name,
            live: await page.live(),
            fleet: false,
            public: Boolean(page.public),
            settingsUrl: route('workspace.machines.settings', { workspace: workspace.slug, machine: machine.id }) + '/status',
        });
    }

    return inertia('workspace/settings/Domains', {
        workspace: await workspace.toPageProps(),
        allowed: workspace.hasCustomDomains(),
        ready: Cloudflare.enabled() || CustomDomains.direct(),
        canChange: await workspace.allows(req.user<User>()!, WorkspacePermission.ManageSettings),
        cnameTarget: CustomDomains.target(),
        subdomain: Dashboard.host() + '/' + workspace.slug,
        dashboard: await present(rows.get(WorkspaceDomain.DASHBOARD) ?? null),
        status: await present(rows.get(WorkspaceDomain.STATUS) ?? null),
        statusPages,
        goUrl: route('workspace.domains.go', { workspace: workspace.slug }),
        docsUrl: DocsUrl.page('guides', 'custom-domains'),
        billingUrl: extensions().upgradeUrl(workspace),
        ...(CustomDomains.direct() ? { direct: true } : {}),
    });
};

export const store: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    await authorizeChange(workspace);
    const data = await req.validate({
        purpose: ['required', Rule.in([WorkspaceDomain.DASHBOARD, WorkspaceDomain.STATUS])],
        hostname: ['nullable', 'string', 'max:253'],
        path: ['nullable', 'string', 'max:40'],
        page: ['nullable', 'string', 'max:60'],
    });

    let hostname = cleanHost((data.hostname as string | null | undefined) ?? null);
    let path = data.path !== undefined && data.path !== null ? String(data.path).toLowerCase().replace(/^[/ ]+|[/ ]+$/g, '') : null;
    const purpose = String(data.purpose);

    if (purpose === WorkspaceDomain.DASHBOARD || path === null || path === '') {
        if (hostname === null) {
            throw ValidationException.withMessages({ hostname: 'Enter the domain, like ops.example.com.' });
        }
        const problem = await CustomDomains.hostnameProblem(hostname);
        if (problem !== null) {
            throw ValidationException.withMessages({ hostname: problem });
        }
        path = null;
    } else {
        hostname = null;
        if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(path) || CustomDomains.RESERVED_PATHS.includes(path)) {
            throw ValidationException.withMessages({ path: 'Use a short path of letters, numbers and dashes, like status, that the dashboard doesn’t use.' });
        }
    }
    const page = purpose === WorkspaceDomain.STATUS ? await statusPageFor(workspace, (data.page as string | null | undefined) ?? null) : null;

    try {
        await CustomDomains.connect(workspace, purpose, hostname, path, page);
    } catch (e) {
        if (!(e instanceof RuntimeException)) throw e;
        throw ValidationException.withMessages({ [hostname !== null ? 'hostname' : 'path']: e.message });
    }

    return back();
};

export const check: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const domain = req.routeParameter<WorkspaceDomain>('domain');
    abortUnless(domain.workspace_id === workspace.id, 404);
    await authorizeChange(workspace);
    if (!(await CustomDomains.refresh(domain, true))) {
        AuditContext.nothingChanged();
    }

    return back();
};

export const destroy: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const domain = req.routeParameter<WorkspaceDomain>('domain');
    abortUnless(domain.workspace_id === workspace.id, 404);
    await authorizeChange(workspace);
    const leaving = domain.purpose === WorkspaceDomain.DASHBOARD && req.attributes.get('custom_domain') === domain.hostname;
    await CustomDomains.disconnect(domain);
    if (domain.purpose === WorkspaceDomain.DASHBOARD) {
        for (const onPath of (await workspace.domains().where('purpose', WorkspaceDomain.STATUS).whereNotNull('path').get()) as WorkspaceDomain[]) {
            await CustomDomains.disconnect(onPath);
        }
    }
    Inertia.flash('toast', { type: 'success', message: 'Disconnected ' + (domain.hostname ?? `/${domain.path}`) + '.' });

    return leaving ? Inertia.location(Dashboard.url(workspace.slug, '/settings/domains')) : back();
};

export const go: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const host = await CustomDomains.dashboardHostFor(workspace.slug);
    const to = localPath(req.query.to);
    if (host === null) {
        return redirect(workspace.url(to));
    }

    const token = Str.random(48);
    let carried: Record<string, unknown> = {};
    for (const hooks of extensions().signInHooks()) {
        carried = { ...carried, ...(await hooks.handoff(req)) };
    }
    await Cache.put(
        `domain-handoff:${token}`,
        {
            user: req.user<User>()!.id,
            host,
            to,
            ip: req.ip(),
            agent: sha256(req.userAgent() ?? ''),
            via: req.session().get(GoogleTeamAccess.VIA, null),
            hd: req.session().get(GoogleTeamAccess.HD, null),
            ...carried,
        },
        HANDOFF_SECONDS,
    );

    return Inertia.location(`https://${host}/_domain/handoff/${token}`);
};

export const handoff: Handler = async (req, params) => {
    const token = String(params.token ?? req.routeParameter('token'));
    const handoff = await Cache.pull<Record<string, unknown> | null>(`domain-handoff:${token}`);
    const host = req.attributes.get('custom_domain');
    if (
        handoff === null ||
        typeof handoff !== 'object' ||
        Array.isArray(handoff) ||
        handoff.host !== host ||
        String(handoff.ip ?? '') !== req.ip() ||
        String(handoff.agent ?? '') !== sha256(req.userAgent() ?? '')
    ) {
        return redirect('/login');
    }

    const user = (await User.query().whereKey(handoff.user).first()) as User | null;
    if (user !== null && user.suspended_at == null) {
        await Auth.login(user);
        await req.session().regenerate();
        const keep: Record<string, string> = {};
        if (typeof handoff.via === 'string' && handoff.via !== '') keep[GoogleTeamAccess.VIA] = handoff.via;
        if (typeof handoff.hd === 'string' && handoff.hd !== '') keep[GoogleTeamAccess.HD] = handoff.hd;
        for (const [key, value] of Object.entries(keep)) req.session().put(key, value);
        for (const hooks of extensions().signInHooks()) {
            await hooks.receiveHandoff(req, handoff, user);
        }
    }

    return redirect(localPath(handoff.to));
};

export const tlsCheck: Handler = async (req) => {
    abortUnless(['127.0.0.1', '::1'].includes(req.remoteAddr()), 404);
    const domain = String(req.query.domain ?? '').toLowerCase();
    const ours = String(config('app.domain') ?? '');
    const allowed =
        domain === Dashboard.host() ||
        (Edition.selfHosted() ? await selfHostedServes(domain, ours) : domain === ours || domain.endsWith(`.${ours}`)) ||
        (await WorkspaceDomain.query().where('hostname', domain).whereIn('state', ['pending', 'active']).exists());

    return response(allowed ? 'ok' : 'denied', allowed ? 200 : 404);
};

async function selfHostedServes(domain: string, ours: string): Promise<boolean> {
    if (ours === '' || domain === ours) {
        return ours !== '';
    }
    if (!domain.endsWith(`.${ours}`)) {
        return false;
    }
    const label = domain.slice(0, -`.${ours}`.length);
    if (['docs', 'feedback'].includes(label)) {
        return true;
    }
    if (label === 'status') {
        const page = config('serveros.status_page');
        return page !== null && page !== undefined && String(page).trim() !== '';
    }

    return WorkspaceSlugs.PATTERN_REGEX.test(label) && (await Workspace.query().where('slug', label).exists());
}

async function authorizeChange(workspace: Workspace): Promise<void> {
    await Gate.authorize('manageSettings', workspace);
    if (!workspace.hasCustomDomains()) {
        throw ValidationException.withMessages({
            hostname: Edition.selfHosted() ? 'Your own domains need a ServerOS license.' : 'Your own domains come with Scale.',
        });
    }
}

async function present(domain: WorkspaceDomain | null): Promise<Record<string, unknown> | null> {
    if (domain === null) return null;
    const dashboard = await WorkspaceDomain.query().where('workspace_id', domain.workspace_id).where('purpose', WorkspaceDomain.DASHBOARD).value<string | null>('hostname');

    return {
        id: domain.id,
        hostname: domain.hostname,
        path: domain.path,
        page: domain.status_page_slug,
        state: domain.state,
        records: (domain.verification as { records?: unknown } | null)?.records ?? [],
        error: domain.error,
        checkedAt: domain.checked_at?.toIso8601String() ?? null,
        url: domain.hostname !== null ? `https://${domain.hostname}` : dashboard !== null && dashboard !== undefined ? `https://${dashboard}/${domain.path}` : null,
    };
}

async function statusPageFor(workspace: Workspace, slug: string | null): Promise<string | null> {
    const fleet = ((await workspace.fleetStatusPage().first()) as WorkspaceStatusPage | null)?.slug ?? null;
    if (slug === null || slug === '' || slug === fleet) {
        if (fleet === null) {
            throw ValidationException.withMessages({ page: 'Set up the fleet status page first, in Settings › Status page, or pick a machine’s page.' });
        }

        return null;
    }
    const mine = await workspace
        .machines()
        .whereHas('statusPage', (q) => q.where('slug', slug))
        .exists();
    if (!mine) {
        throw ValidationException.withMessages({ page: 'That status page isn’t in this workspace.' });
    }

    return slug;
}

/** Lower case, no scheme, path, port or trailing dot. */
function cleanHost(value: string | null): string | null {
    let host = String(value ?? '').trim().toLowerCase();
    host = host.replace(/^[a-z]+:\/\//, '');
    // strtok($value, '/?#'): the first token, skipping leading delimiters.
    host = host.replace(/^[/?#]+/, '').split(/[/?#]/, 1)[0] ?? '';
    host = host.replace(/^[. ]+|[. ]+$/g, '');
    host = host.replace(/:\d+$/, '');

    return host === '' ? null : host;
}

/** Local paths only: "//host" would redirect off-site. */
function localPath(to: unknown): string {
    const path = typeof to === 'string' ? to : '/';

    return path.startsWith('/') && !path.startsWith('//') ? path : '/';
}

function sha256(value: string): string {
    return crypto.createHash('sha256').update(value).digest('hex');
}

