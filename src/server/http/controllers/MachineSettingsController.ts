/**
 * App\Http\Controllers\MachineSettingsController (app/Http/Controllers/MachineSettingsController.php):
 * a machine's settings page and what it saves.
 *
 *   show                GET    {workspace}/machines/{machine}/settings[/{tab}]          workspace.machines.settings
 *   update              PATCH  {workspace}/machines/{machine}                           workspace.machines.update                  #[Audited]
 *   updateStatusPage    PUT    {workspace}/machines/{machine}/status-page               workspace.machines.status-page.update      #[Audited]
 *   updateStatusImage   POST   {workspace}/machines/{machine}/status-page/{kind}        workspace.machines.status-page.image.update   #[Audited]
 *   destroyStatusImage  DELETE {workspace}/machines/{machine}/status-page/{kind}        workspace.machines.status-page.image.destroy  #[Audited]
 *   updatePolicy        PUT    {workspace}/machines/{machine}/policy                    workspace.machines.policy.update           #[Audited]
 *   installUpdate       POST   {workspace}/machines/{machine}/daemon-update             workspace.machines.daemon-update           #[Audited]
 *   updateLogSkip       PUT    {workspace}/machines/{machine}/log-skip                  workspace.machines.log-skip.update         #[Audited]
 *   updateIcon          POST   {workspace}/machines/{machine}/icon                      workspace.machines.icon.update             #[NotAudited]
 *   destroyIcon         DELETE {workspace}/machines/{machine}/icon                      workspace.machines.icon.destroy            #[NotAudited]
 */
import { Gate } from '@/server/auth/gate';
import { MachineEnvironment } from '@/server/enums/MachineEnvironment';
import { now } from '@/server/laravel/clock';
import { config } from '@/server/laravel/config';
import { app } from '@/server/laravel/container';
import { Str } from '@/server/laravel/str';
import { __ } from '@/server/laravel/translator';
import { Rule, ValidationException } from '@/server/laravel/validation';
import { inspectFile } from '@/server/laravel/validation/files';
import { Activity } from '@/server/models/Activity';
import type { Machine } from '@/server/models/Machine';
import { MachineMove } from '@/server/models/MachineMove';
import { StatusPage } from '@/server/models/StatusPage';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Storage } from '@/server/storage';
import { Audited, NotAudited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { DaemonFacts } from '@/server/support/DaemonFacts';
import { DaemonGatewayClient } from '@/server/support/DaemonGatewayClient';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { DaemonUpdates } from '@/server/support/DaemonUpdates';
import { CloudServers } from '@/server/support/Integrations/Servers/CloudServers';
import { TailscaleDevices } from '@/server/support/Integrations/Tailscale/TailscaleDevices';
import { LogSkipRules, type Rules as SkipRules } from '@/server/support/Logs/LogSkipRules';
import { CloudflareTunnel } from '@/server/support/Machines/CloudflareTunnel';
import { MachineDataEraser } from '@/server/support/Machines/MachineDataEraser';
import { MachineMetadata } from '@/server/support/Machines/MachineMetadata';
import { MachineMoves } from '@/server/support/Machines/MachineMoves';
import { MachineName } from '@/server/support/Machines/MachineName';
import { MachinePolicies } from '@/server/support/Machines/MachinePolicies';
import { StatusReport } from '@/server/support/StatusPages/StatusReport';
import { Tags } from '@/server/support/Tags/Tags';
import { TrafficSwitch } from '@/server/support/Traffic/TrafficSwitch';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { inertia, Inertia } from '../inertia';
import { back } from '../redirect';
import { MachineResource } from '../resources/MachineResource';
import { abortUnless } from '../responses';
import { route } from '../router';
import type { Handler } from '../types';

export const audit: ControllerAudit = {
    updatePolicy: Audited,
    installUpdate: Audited,
    updateLogSkip: Audited,
    update: Audited,
    updateStatusPage: Audited,
    updateStatusImage: Audited,
    destroyStatusImage: Audited,
    updateIcon: NotAudited('Cosmetic'),
    destroyIcon: NotAudited('Cosmetic'),
};

type Bag = Record<string, unknown>;

const isBag = (v: unknown): v is Bag => v !== null && typeof v === 'object' && !Array.isArray(v);
const values = (v: unknown): unknown[] => (Array.isArray(v) ? v : isBag(v) ? Object.values(v) : []);
/** PHP's (bool) of a validated `boolean` field. */
const bool = (v: unknown): boolean => v === true || v === 1 || v === '1' || v === 'true' || v === 'on' || v === 'yes';
const filled = (v: unknown): boolean => v !== null && v !== undefined && !(typeof v === 'string' && v.trim() === '') && !(Array.isArray(v) && v.length === 0);

function onMainDomain(path: string): string {
    return String(config('app.url') ?? '').replace(/\/+$/, '') + path;
}

async function owned(req: Parameters<Handler>[0]): Promise<[Workspace, Machine]> {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    abortUnless(machine.workspace_id === workspace.id, 404);

    return [workspace, machine];
}

async function pageFor(machine: Machine): Promise<StatusPage> {
    return (await machine.related<StatusPage | null>('statusPage')) ?? (await StatusPage.draftFor(machine));
}

async function policyProps(workspace: Workspace, machine: Machine): Promise<Bag> {
    const { policy, from } = await MachinePolicies.resolve(machine);
    const release = await DaemonUpdates.available(machine);
    let rule = null;
    if (from === 'rule') {
        let first: { field: string; value: string } | null = null;
        for (const candidate of (policy.applies_to ?? []) as { field: string; value: string }[]) {
            if (await MachineMetadata.matches(machine, candidate.field, candidate.value)) {
                first = candidate;
                break;
            }
        }
        rule = await MachinePolicies.describeRule((await machine.related<Workspace>('workspace'))!, first);
    }
    const options = await workspace.machinePolicies().orderByDesc('is_default').orderBy('name').get();
    const version = String(machine.daemon_version ?? '');

    return {
        current: policy.toPageProps(),
        from,
        rule,
        choice: machine.machine_policy_id ?? null,
        options: options.map((p) => ({ id: p.id, name: p.name, isDefault: p.is_default })),
        pending: machine.policy_pending,
        supported: DaemonJobQueue.canFollowPolicy(machine),
        since: 'v' + String(config('daemon.policy_since') ?? ''),
        daemon: {
            version: machine.daemon_version ?? null,
            available: release?.version ?? null,
            notesUrl: release?.notes_url ?? null,
            compareUrl: release !== null && /^v?\d+\.\d+\.\d+/.test(version) ? 'https://github.com/serveroshq/daemon/compare/v' + version.replace(/^v+/, '') + '...' + release.version : null,
            pinned: policy.updates === 'pinned' ? policy.pinned_version : null,
            online: machine.isOnline(),
        },
    };
}

async function skippedLogs(machine: Machine): Promise<{ rule: string; services: { service: string; lines: number }[] }[]> {
    const rules = (machine.log_skip ?? LogSkipRules.none()).services;
    const stored = await MachineDataEraser.skippedServices(machine, rules);

    return rules.map((rule) => ({ rule, services: stored.filter((s) => LogSkipRules.matchesService(rule, s.service)) }));
}

/** The machine's last move: under way, or over for less than a week. */
async function moveProps(machine: Machine): Promise<Bag | null> {
    const move = await MachineMove.query().where('from_machine_id', machine.id).latest('id').first();
    if (move === null || (move.finished_at !== null && move.finished_at.lt(now().subDays(7)))) return null;

    return MachineMoves.present(move);
}

export const show: Handler = async (req) => {
    const [workspace, machine] = await owned(req);

    const page = await pageFor(machine);
    const report = new StatusReport(page);
    const config_ = (page.services ?? {}) as Record<string, Bag>;
    const inventory = values(isBag(machine.inventory) ? (machine.inventory as Bag).services : []).filter((s): s is Bag => isBag(s) && typeof s.key === 'string');
    const names: Record<string, string> = {};
    for (const s of inventory) names[String(s.key)] = String(s.name ?? '');
    const suggested = StatusReport.friendlyNames(names);
    const canManage = await Gate.allows('manageMachines', workspace);
    const facts = (machine.facts ?? {}) as Bag;
    const hosting = isBag(facts.hosting) ? facts.hosting : {};
    const shown = (key: string): Bag => (isBag(config_[key]) ? config_[key] : {});

    const monitors = await report.allMonitors();

    return inertia('workspace/MachineSettings', {
        workspace: await workspace.toPageProps(),
        machine: await new MachineResource(machine).resolve(),
        canManage,
        moveTargets: canManage
            ? (await workspace.machines().whereKeyNot(machine.id).orderBy('name').get()).map((m) => ({ id: m.id, name: m.name }))
            : [],
        move: canManage ? await moveProps(machine) : null,
        movesEnabled: MachineMoves.enabled(req.user<User>()),
        deployEnabled: Boolean(config('daemon.commands_enabled')) && filled(config('daemon.gateway_internal_url')),
        detected: {
            provider: DaemonFacts.provider(facts as never),
            region: MachineMetadata.detectedRegion(machine),
            tier: typeof hosting.instance_type === 'string' ? hosting.instance_type : null,
        },
        providers: (await MachineMetadata.inUse(workspace)).providers,
        tags: await Tags.forPage(workspace),
        updatesWaiting: Math.trunc(Number(machine.updates_count ?? 0)),
        policy: await policyProps(workspace, machine),
        tunnel: CloudflareTunnel.offered()
            ? {
                  supported: CloudflareTunnel.supported(machine),
                  since: 'v' + String(config('daemon.tunnel_since') ?? ''),
                  current: machine.tunnel ?? null,
                  target: CloudflareTunnel.target(machine),
                  changing: (await CloudflareTunnel.changing(machine))?.id ?? null,
              }
            : null,
        traffic: await TrafficSwitch.props(machine),
        cloudServer: canManage ? await CloudServers.machineProps(machine) : null,
        tailnet: canManage ? await TailscaleDevices.machineProps(machine) : null,
        logSkip: {
            available: DaemonJobQueue.canSkipLogs(machine),
            since: 'v' + String(config('daemon.log_skip_since') ?? ''),
            rules: machine.log_skip ?? LogSkipRules.none(),
        },
        statusPage: {
            exists: page.exists,
            enabled: page.enabled,
            public: page.public,
            slug: page.slug,
            title: page.title ?? null,
            pageTitle: page.page_title ?? null,
            iconUrl: page.iconUrl(),
            faviconUrl: page.faviconUrl(),
            description: page.description ?? null,
            includeNew: page.include_new,
            showUptime: page.show_uptime,
            notice: page.notice ?? null,
            noticeKind: page.notice_kind ?? 'info',
            url: onMainDomain(route('status.show', page.slug, false)),
            badgeUrl: onMainDomain(route('status.badge', page.slug, false)),
            jsonUrl: onMainDomain(route('status.json', page.slug, false)),
            subscribers: page.exists ? await page.subscribers().whereNotNull('confirmed_at').count() : 0,
            services: inventory.map((service) => {
                const key = String(service.key);
                const details = isBag(service.details) ? service.details : {};
                const c = shown(key);
                return {
                    key,
                    name: service.name,
                    kind: service.kind ?? 'other',
                    image: details.image ?? null,
                    status: service.status ?? 'unknown',
                    shown: c.shown ?? page.include_new,
                    quiet: Boolean(c.quiet ?? false),
                    label: c.label ?? null,
                    suggested: suggested[key] ?? StatusReport.friendlyName(String(service.name ?? '')),
                };
            }),
            monitors: monitors.map((monitor) => {
                const c = shown('monitor:' + monitor.id);
                return {
                    key: 'monitor:' + monitor.id,
                    id: monitor.id,
                    name: monitor.name,
                    target: monitor.target(),
                    status: monitor.status,
                    shown: c.shown ?? page.include_new,
                    quiet: Boolean(c.quiet ?? false),
                    label: c.label ?? null,
                };
            }),
            preview: await report.toArray(),
        },
        collectedData: Inertia.optional(() => MachineDataEraser.make().summary(machine)),
        skippedLogs: Inertia.optional(() => skippedLogs(machine)),
        planAllows: workspace.hasStatusPages(),
        environments: MachineEnvironment.cases(),
    });
};

export const updatePolicy: Handler = async (req) => {
    const [workspace, machine] = await owned(req);
    await Gate.authorize('manageMachines', workspace);
    const data = await req.validate({
        policy: ['nullable', 'integer', Rule.exists('machine_policies', 'id').where('workspace_id', workspace.id)],
    });

    const before = await MachinePolicies.for(machine);
    await machine.forceFill({ machine_policy_id: data.policy === null || data.policy === undefined ? null : Math.trunc(Number(data.policy)) }).save();
    machine.unsetRelation('policy');
    const after = await MachinePolicies.for(machine);
    if (machine.wasChanged('machine_policy_id')) {
        await Activity.record(workspace, 'machine.policy', machine.name, machine, null, { from: before.name, to: after.name });
    } else {
        AuditContext.nothingChanged();
    }
    if (before.id !== after.id) {
        await MachinePolicies.sync(machine);
    }

    return back();
};

export const installUpdate: Handler = async (req) => {
    const [workspace, machine] = await owned(req);
    await Gate.authorize('manageMachines', workspace);

    let release;
    try {
        release = await DaemonUpdates.make().install(machine);
    } catch (e) {
        if (!(e instanceof RuntimeException)) throw e;
        throw ValidationException.withMessages({ update: e.message });
    }
    await Activity.record(workspace, 'machine.daemon_update', machine.name, machine, null, { from: machine.daemon_version, to: release.version });
    Inertia.flash('toast', {
        type: 'success',
        message: __(':name is updating to :version. It reconnects by itself in a minute or so.', { name: machine.name, version: release.version }),
    });

    return back();
};

export const updateLogSkip: Handler = async (req) => {
    const [workspace, machine] = await owned(req);
    await Gate.authorize('manageMachines', workspace);
    await req.validate({
        services: ['present', 'array'],
        'services.*': ['nullable', 'string'],
        patterns: ['present', 'array'],
        'patterns.*.service': ['nullable', 'string'],
        'patterns.*.pattern': ['nullable', 'string'],
    });
    const rules = LogSkipRules.fromInput(req.only('services', 'patterns'));

    if (!DaemonJobQueue.canSkipLogs(machine)) {
        throw ValidationException.withMessages({ services: 'This machine’s daemon is too old to skip logs. It updates itself, or run “sudo serverosd update” on the server.' });
    }

    try {
        const gateway = app.make<DaemonGatewayClient>('App\\Support\\DaemonGatewayClient', () => new DaemonGatewayClient());
        await gateway.control(machine, { type: 'reconfigure', log_skip: rules });
    } catch (e) {
        if (!(e instanceof RuntimeException)) throw e;
        throw ValidationException.withMessages({ services: e.message + ' Try again once it’s online.' });
    }

    const before: SkipRules = machine.log_skip ?? LogSkipRules.none();
    if (JSON.stringify(before) === JSON.stringify(rules)) {
        AuditContext.nothingChanged();
        return back();
    }
    await machine.forceFill({ log_skip: rules }).save();
    await Activity.record(workspace, 'machine.log_skip', machine.name, machine, null, { services: rules.services.length, patterns: rules.patterns.length });

    const added = LogSkipRules.added(before, rules);
    const services = await MachineDataEraser.skippedServices(machine, added.services);
    const patterns = added.patterns.length > 0 && (await MachineDataEraser.storedLogLines(machine)) > 0;
    if (services.length > 0 || patterns) {
        Inertia.flash('logSkipOffer', { services, lines: services.reduce((sum, s) => sum + s.lines, 0), patterns });
    }

    return back();
};

export const update: Handler = async (req) => {
    const [workspace, machine] = await owned(req);
    await Gate.authorize('manageMachines', workspace);

    const data = await req.validate({
        name: ['required', 'string', 'max:255', MachineName.rule()],
        environment: ['required', Rule.enum(MachineEnvironment)],
        provider: ['sometimes', 'nullable', 'string', 'max:60'],
        region: ['sometimes', 'nullable', 'string', 'max:60'],
        tier: ['sometimes', 'nullable', 'string', 'max:60'],
        tags: ['sometimes', 'nullable', 'array', 'max:' + Tags.MAX_PER_RESOURCE],
        'tags.*': ['required'],
    });

    machine.forceFill({ name: String(data.name).trim(), environment: MachineEnvironment.from(data.environment) });
    if (machine.isDirty('name')) {
        await Activity.record(workspace, 'machine.rename', machine.name, machine, null, { from: machine.getOriginal('name') });
    }
    if (machine.isDirty('environment')) {
        await Activity.record(workspace, 'machine.environment', machine.name, machine, null, { to: machine.environment });
    }

    const metadata: Partial<Record<'provider' | 'region' | 'tier', string | null>> = {};
    for (const field of ['provider', 'region', 'tier'] as const) {
        if (Object.hasOwn(data, field)) metadata[field] = data[field] === null || data[field] === undefined ? null : String(data[field]);
    }
    const tags = Object.hasOwn(data, 'tags') ? await Tags.resolve(workspace, values(data.tags ?? []), true) : null;
    const changed = await MachinePolicies.whileChanging(workspace, [machine.id], async () => {
        const fields = MachineMetadata.apply(machine, metadata);
        await machine.save();
        if (tags !== null && (await Tags.change(workspace, 'machine', [machine.id], tags)) > 0) {
            fields.push('tags');
        }
        return fields;
    });
    if (changed.length > 0) {
        await Activity.record(workspace, 'machine.metadata', machine.name, machine, null, { fields: changed });
    }
    if (!machine.wasChanged(['name', 'environment']) && changed.length === 0) {
        AuditContext.nothingChanged();
    }

    return back();
};

export const updateStatusPage: Handler = async (req) => {
    const [workspace, machine] = await owned(req);
    await Gate.authorize('manageMachines', workspace);

    const page = await pageFor(machine);
    const unique = Rule.unique('status_pages', 'slug');
    if (page.exists) unique.ignore(page.id);

    const data = await req.validate(
        {
            enabled: ['required', 'boolean'],
            public: ['required', 'boolean'],
            slug: ['required', 'string', 'min:3', 'max:60', 'regex:/^[a-z0-9]+(?:-[a-z0-9]+)*$/', unique, Rule.unique('workspace_status_pages', 'slug')],
            title: ['nullable', 'string', 'max:80'],
            page_title: ['nullable', 'string', 'max:120'],
            description: ['nullable', 'string', 'max:280'],
            include_new: ['required', 'boolean'],
            show_uptime: ['required', 'boolean'],
            notice: ['nullable', 'string', 'max:500'],
            notice_kind: ['nullable', Rule.in([...StatusPage.NOTICE_KINDS])],
            services: ['present', 'array', 'list', 'max:500'],
            'services.*.key': ['required', 'string', 'max:300'],
            'services.*.shown': ['required', 'boolean'],
            'services.*.label': ['nullable', 'string', 'max:60'],
            'services.*.quiet': ['sometimes', 'boolean'],
            'services.*.section': ['sometimes', 'nullable', 'string', 'max:60'],
        },
        {
            'slug.regex': 'Use lowercase letters, numbers and single dashes.',
            'slug.unique': 'That address is taken.',
        },
    );

    if (bool(data.enabled) && !workspace.hasStatusPages()) {
        return back().withErrors({ enabled: 'Status pages aren’t included in this workspace’s plan.' });
    }

    const stored = (page.services ?? {}) as Record<string, Bag>;
    const services: Record<string, Bag> = {};
    for (const raw of values(data.services)) {
        const service = raw as Bag;
        const key = String(service.key);
        const label = String(service.label ?? '').trim();
        services[key] = { shown: bool(service.shown), label: label === '' ? null : label };
        if (bool(service.shown) && bool(service.quiet ?? false)) {
            services[key].quiet = true;
        }
        const section = String((Object.hasOwn(service, 'section') ? service.section : isBag(stored[key]) ? stored[key].section : null) ?? '').trim();
        if (section !== '' && key.startsWith('monitor:')) {
            services[key].section = section;
        }
    }

    page.fill({
        enabled: bool(data.enabled),
        public: bool(data.public),
        slug: data.slug,
        title: filled(data.title) ? String(data.title).trim() : null,
        page_title: filled(data.page_title) ? String(data.page_title).trim() : null,
        description: filled(data.description) ? String(data.description).trim() : null,
        include_new: bool(data.include_new),
        show_uptime: bool(data.show_uptime),
        notice: filled(data.notice) ? String(data.notice).trim() : null,
        notice_kind: filled(data.notice) ? (data.notice_kind ?? 'info') : null,
        services,
    });
    page.machine_id = machine.id;
    const wasLive = Boolean(page.getOriginal('enabled'));
    await page.save();
    const action = page.enabled && !wasLive ? 'status_page.publish' : !page.enabled && wasLive ? 'status_page.unpublish' : 'status_page.update';
    await Activity.record(workspace, action, page.title || machine.name, machine);

    return back();
};

export const updateStatusImage: Handler = async (req) => {
    const [workspace, machine] = await owned(req);
    await Gate.authorize('manageMachines', workspace);
    const kind = req.routeParameter<string>('kind') as keyof typeof StatusPage.BRANDING_IMAGES;
    await req.validate({ [kind]: StatusPage.brandingImageRules(kind) });

    const page = await pageFor(machine);
    // HasStatusBranding::storeBrandingImage().
    const column = StatusPage.BRANDING_IMAGES[kind];
    const previous = page.getAttribute(column);
    const file = req.file(kind)!;
    const extension = (await inspectFile(file)).extension;
    const path = await Storage.disk('public').putFileAs('status-pages', file, Str.random(40) + (extension ? `.${extension}` : ''));
    if (!path) {
        throw new RuntimeException('Couldn’t save the image.');
    }
    await page.forceFill({ [column]: path }).save();
    if (previous !== null && previous !== undefined) {
        await Storage.disk('public').delete(String(previous));
    }
    await Activity.record(workspace, 'status_page.update', page.title || machine.name, machine);

    return back();
};

export const destroyStatusImage: Handler = async (req) => {
    const [workspace, machine] = await owned(req);
    await Gate.authorize('manageMachines', workspace);
    const kind = req.routeParameter<string>('kind') as keyof typeof StatusPage.BRANDING_IMAGES;

    const page = await machine.related<StatusPage | null>('statusPage');
    if (page !== null && (await page.removeBrandingImage(kind))) {
        await Activity.record(workspace, 'status_page.update', page.title || machine.name, machine);
    } else {
        AuditContext.nothingChanged();
    }

    return back();
};

export const updateIcon: Handler = async (req) => {
    const [workspace, machine] = await owned(req);
    await Gate.authorize('manageMachines', workspace);
    await req.validate({ icon: ['required', 'image', 'mimes:png,jpg,jpeg,webp,gif', 'max:2048', 'dimensions:max_width=4000,max_height=4000'] });

    const previous = machine.icon_path;
    const file = req.file('icon')!;
    const extension = (await inspectFile(file)).extension;
    const stored = await Storage.disk('public').putFileAs('machine-icons', file, Str.random(40) + (extension ? `.${extension}` : ''));
    await machine.forceFill({ icon_path: stored }).save();
    if (previous !== null && previous !== undefined) {
        await Storage.disk('public').delete(previous);
    }

    return back();
};

export const destroyIcon: Handler = async (req) => {
    const [workspace, machine] = await owned(req);
    await Gate.authorize('manageMachines', workspace);

    if (machine.icon_path !== null && machine.icon_path !== undefined) {
        await Storage.disk('public').delete(machine.icon_path);
        await machine.forceFill({ icon_path: null }).save();
    }

    return back();
};

