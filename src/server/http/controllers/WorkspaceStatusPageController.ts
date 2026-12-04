/** App\Http\Controllers\WorkspaceStatusPageController: the workspace's one status page for every machine (Settings > Status page). */
import { Gate } from '@/server/auth/gate';
import { config } from '@/server/laravel/config';
import { parseUrlHost } from '@/server/laravel/php';
import { Str } from '@/server/laravel/str';
import { Rule } from '@/server/laravel/validation';
import { Activity } from '@/server/models/Activity';
import type { Machine } from '@/server/models/Machine';
import { Monitor } from '@/server/models/Monitor';
import { StatusPage } from '@/server/models/StatusPage';
import type { Workspace } from '@/server/models/Workspace';
import { WorkspaceStatusPage } from '@/server/models/WorkspaceStatusPage';
import { Audited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { Edition } from '@/server/support/Edition';
import { FleetStatusReport } from '@/server/support/StatusPages/FleetStatusReport';
import { Tags } from '@/server/support/Tags/Tags';
import { inertia } from '../inertia';
import { back } from '../redirect';
import type { Handler } from '../types';

type Bag = Record<string, unknown>;

export const audit: ControllerAudit = {
    update: Audited,
    updateImage: Audited,
    destroyImage: Audited,
};

const phpTrim = (s: string) => s.replace(/^[ \t\n\r\0\x0B]+|[ \t\n\r\0\x0B]+$/g, '');
const filled = (v: unknown) => v !== null && v !== undefined && !(typeof v === 'string' && phpTrim(v) === '') && !(Array.isArray(v) && v.length === 0);
const truthy = (v: unknown) => v === true || v === 1 || v === '1' || v === 'true';
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : v !== null && typeof v === 'object' ? Object.values(v as Bag) : []);
const intval = (v: unknown) => Math.trunc(Number(v)) || 0;
const uniqueInts = (v: unknown) => [...new Set(list(v).map(intval))];

async function draft(workspace: Workspace): Promise<WorkspaceStatusPage> {
    const base = Str.slug(workspace.name) || 'status';
    let slug = base;
    while ((await WorkspaceStatusPage.query().where('slug', slug).exists()) || (await StatusPage.query().where('slug', slug).exists())) {
        slug = base + '-' + Str.lower(Str.random(4));
    }

    const page = new WorkspaceStatusPage({ slug, enabled: false, public: true, show_uptime: true });
    page.setRelation('workspace', workspace);

    return page;
}

async function pageOf(workspace: Workspace): Promise<WorkspaceStatusPage> {
    return (await workspace.related<WorkspaceStatusPage | null>('fleetStatusPage')) ?? (await draft(workspace));
}

/** WorkspaceStatusPageController::cleanLayout(). */
export function cleanLayout(layout: Bag): Bag | null {
    const sections = list(layout.sections)
        .map((s) => {
            const section = (s ?? {}) as Bag;
            return {
                name: phpTrim(String(section.name ?? '')),
                components: [...new Set(list(section.components).map(String))],
            };
        })
        .filter((section) => section.components.length > 0);
    const headings: Record<string, string> = {};
    const rawHeadings = layout.headings !== null && typeof layout.headings === 'object' ? (layout.headings as Bag) : {};
    for (const [key, h] of Object.entries(rawHeadings)) {
        const value = phpTrim(String(h ?? ''));
        if (value !== '') headings[key] = value;
    }
    const order = uniqueInts(layout.order);

    if (sections.length === 0 && Object.keys(headings).length === 0 && order.length === 0) return null;
    const out: Bag = {};
    if (sections.length > 0) out.sections = sections;
    if (Object.keys(headings).length > 0) out.headings = headings;
    if (order.length > 0) out.order = order;

    return out;
}

export const show: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const page = await pageOf(workspace);
    const layout = (page.layout ?? {}) as Bag;

    const machines = (await workspace.machines().whereNotNull('uid').with('statusPage').orderBy('name').get()) as Machine[];
    const monitors = (await Monitor.query().where('workspace_id', workspace.id).whereNull('machine_id').orderBy('name').get()) as Monitor[];

    return inertia('workspace/settings/StatusPage', {
        workspace: await workspace.toPageProps(),
        canManage: await Gate.allows('manageMachines', workspace),
        planAllows: workspace.hasFleetStatusPage(),
        host: parseUrlHost(String(config('app.url') ?? '')),
        page: {
            exists: page.exists,
            enabled: page.enabled,
            public: page.public,
            slug: page.slug,
            title: page.title,
            pageTitle: page.page_title,
            iconUrl: page.iconUrl(),
            faviconUrl: page.faviconUrl(),
            description: page.description,
            notice: page.notice,
            noticeKind: page.notice_kind ?? 'info',
            showUptime: page.show_uptime,
            machines: page.machines ?? null,
            tags: page.tags ?? [],
            newMachines: page.new_machines ?? 'machine',
            layout: {
                sections: layout.sections ?? [],
                headings: layout.headings ?? {},
                order: layout.order ?? [],
            },
            monitors: page.monitors ?? [],
            subscribers: page.exists ? await page.subscribers().whereNotNull('confirmed_at').count() : 0,
            live: page.exists && (await page.live()),
        },
        machines: machines.map((machine) => ({
            id: machine.id,
            name: machine.name,
            online: machine.isOnline(),
            hasOwnSettings: (machine.getRelation('statusPage') ?? null) !== null,
        })),
        tags: (await Tags.forPage(workspace)) as never,
        components: page.exists ? await FleetStatusReport.components(page) : [],
        monitors: monitors.map((monitor) => ({
            id: monitor.id,
            name: monitor.name,
            target: monitor.type === 'http' ? monitor.url : `${monitor.host ?? ''}:${monitor.port ?? ''}`,
            paused: monitor.paused,
        })),
    } as never);
};

export const update: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    await Gate.authorize('manageMachines', workspace);
    const page = await pageOf(workspace);

    const data = await req.validate(
        {
            enabled: ['required', 'boolean'],
            public: ['required', 'boolean'],
            slug: [
                'required',
                'string',
                'min:3',
                'max:60',
                'regex:/^[a-z0-9]+(?:-[a-z0-9]+)*$/',
                Rule.unique('workspace_status_pages', 'slug').ignore(page.id ?? null),
                Rule.unique('status_pages', 'slug'),
            ],
            title: ['nullable', 'string', 'max:80'],
            page_title: ['nullable', 'string', 'max:120'],
            description: ['nullable', 'string', 'max:280'],
            notice: ['nullable', 'string', 'max:500'],
            notice_kind: ['nullable', Rule.in([...StatusPage.NOTICE_KINDS])],
            show_uptime: ['required', 'boolean'],
            machines: ['nullable', 'array', 'max:500'],
            'machines.*': ['integer', Rule.exists('machines', 'id').where('workspace_id', workspace.id)],
            monitors: ['nullable', 'array', 'max:200'],
            'monitors.*': ['integer', Rule.exists('monitors', 'id').where('workspace_id', workspace.id).whereNull('machine_id')],
            tags: ['nullable', 'array', 'max:100'],
            'tags.*': ['integer', Rule.exists('tags', 'id').where('workspace_id', workspace.id)],
            new_machines: ['sometimes', Rule.in(['machine', 'services'])],
            layout: ['sometimes', 'nullable', 'array'],
            'layout.sections': ['sometimes', 'array', 'max:50'],
            'layout.sections.*.name': ['nullable', 'string', 'max:60'],
            'layout.sections.*.components': ['present', 'array', 'max:500'],
            'layout.sections.*.components.*': ['string', 'max:320'],
            'layout.headings': ['sometimes', 'array'],
            'layout.headings.*': ['nullable', 'string', 'max:60'],
            'layout.order': ['sometimes', 'array', 'max:500'],
            'layout.order.*': ['integer'],
        } as never,
        {
            'slug.regex': 'Use lowercase letters, numbers and single dashes.',
            'slug.unique': 'That address is taken.',
        },
    );

    const enabled = truthy(data.enabled);
    if (enabled && !workspace.hasFleetStatusPage()) {
        return back().withErrors({ enabled: Edition.selfHosted() ? 'One status page for every machine needs a ServerOS license.' : 'One status page for every machine comes with Scale.' });
    }

    page.fill({
        enabled,
        public: truthy(data.public),
        slug: data.slug,
        title: filled(data.title) ? phpTrim(String(data.title)) : null,
        page_title: filled(data.page_title) ? phpTrim(String(data.page_title)) : null,
        description: filled(data.description) ? phpTrim(String(data.description)) : null,
        notice: filled(data.notice) ? phpTrim(String(data.notice)) : null,
        notice_kind: filled(data.notice) ? (data.notice_kind ?? 'info') : null,
        show_uptime: truthy(data.show_uptime),
        machines: data.machines !== undefined && data.machines !== null ? uniqueInts(data.machines) : null,
        monitors: filled(data.monitors) ? uniqueInts(data.monitors) : null,
        tags: filled(data.tags) ? uniqueInts(data.tags) : null,
        new_machines: data.new_machines ?? page.new_machines ?? 'machine',
        layout: 'layout' in data ? cleanLayout((data.layout ?? {}) as Bag) : page.layout,
    });
    page.workspace_id = workspace.id;
    await page.save();

    await Activity.record(workspace, 'status_page.fleet', page.title || workspace.name, null, null, { enabled: page.enabled });

    return back();
};

export const updateImage: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    await Gate.authorize('manageMachines', workspace);
    const kind = req.routeParameter<string>('kind') as keyof typeof WorkspaceStatusPage.BRANDING_IMAGES;
    await req.validate({ [kind]: WorkspaceStatusPage.brandingImageRules(kind) });

    const page = await pageOf(workspace);
    page.workspace_id = workspace.id;
    await page.storeBrandingImage(kind, req.file(kind)!);
    await Activity.record(workspace, 'status_page.fleet', page.title || workspace.name, null, null, { changed: kind });

    return back();
};

export const destroyImage: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    await Gate.authorize('manageMachines', workspace);
    const kind = req.routeParameter<string>('kind') as keyof typeof WorkspaceStatusPage.BRANDING_IMAGES;

    const page = await workspace.related<WorkspaceStatusPage | null>('fleetStatusPage');
    if (page !== null && (await page.removeBrandingImage(kind))) {
        await Activity.record(workspace, 'status_page.fleet', page.title || workspace.name, null, null, { removed: kind });
    } else {
        AuditContext.nothingChanged();
    }

    return back();
};
