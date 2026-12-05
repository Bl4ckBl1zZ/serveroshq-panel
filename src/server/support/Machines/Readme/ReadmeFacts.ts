/**
 * App\Support\Machines\Readme\ReadmeFacts: what the machine readme says,
 * built only from what the panel stores (inventory, deploys, projects,
 * backups, vulnerabilities, health): the machine, its sites and services, how
 * they're wired, where data lives, what's risky and what looks good.
 */
import { Carbon } from '@/server/laravel/carbon';
import { now } from '@/server/laravel/clock';
import { intval } from '@/server/laravel/php';
import { __, type Replace } from '@/server/laravel/translator';
import { route } from '@/server/http/router';
import { AgentFix } from '@/server/models/AgentFix';
import { Backup } from '@/server/models/Backup';
import type { BackupDestination } from '@/server/models/BackupDestination';
import { DaemonJob } from '@/server/models/DaemonJob';
import { ExternalService } from '@/server/models/ExternalService';
import { ExternalServiceLink } from '@/server/models/ExternalServiceLink';
import { Machine } from '@/server/models/Machine';
import { MachineSshAccess } from '@/server/models/MachineSshAccess';
import { MachineVulnerability } from '@/server/models/MachineVulnerability';
import { Monitor } from '@/server/models/Monitor';
import type { Project } from '@/server/models/Project';
import { ProjectLink } from '@/server/models/ProjectLink';
import { ProjectMachine } from '@/server/models/ProjectMachine';
import { ProjectNode } from '@/server/models/ProjectNode';
import { Vulnerability } from '@/server/models/Vulnerability';
import type { Workspace } from '@/server/models/Workspace';
import { WorkspaceExport } from '@/server/support/Code/WorkspaceExport';
import { DeployOnPush } from '@/server/support/Deploys/DeployOnPush';
import { ServiceLabels } from '@/server/support/Deploys/ServiceLabels';
import { Firewall, type FirewallView } from '@/server/support/Firewall';
import { WorkspaceHealth } from '@/server/support/Health/WorkspaceHealth';
import { RegionPlaces } from '@/server/support/Machines/RegionPlaces';
import { Placement } from '@/server/support/Projects/Placement';
import { ProjectFacts } from '@/server/support/Projects/ProjectFacts';
import { ExistingSites, type Site } from '@/server/support/Traffic/ExistingSites';

type Raw = Record<string, unknown>;

export interface ReadmeService {
    id: string;
    key: string | null;
    name: string;
    kind: string;
    how: string;
    ports: number[];
    status: string;
    logo: string | null;
    iconUrl: string | null;
    image: string | null;
    app: string | null;
    framework: string | null;
    repo: string | null;
    branch: string | null;
    deploysOnPush: boolean;
    domains: string[];
    project: string | null;
    roots: string[];
}

export interface Entry {
    id: string;
    name: string;
    logo: string | null;
    port: number | null;
    note: string | null;
    state: string;
}

export interface WiredApp {
    id: string;
    name: string;
    logo: string | null;
    port: number | null;
    note: string | null;
    routed: boolean;
}

/** A service outside the workspace's machines that a service here was linked to by hand. */
export interface OutsideDep {
    id: number;
    kind: string;
    provider: string | null;
    iconUrl: string | null;
    href: string;
}

export interface Dep {
    id: string;
    name: string;
    logo: string | null;
    port: number | null;
    note: string | null;
    machine: { id: number; name: string } | null;
    from: string[];
    private: boolean;
    /** Only on an external service: deps without it keep the shape PHP wrote (and the readme's hash). */
    external?: OutsideDep;
}

export interface Wiring {
    entry: Entry | null;
    apps: WiredApp[];
    deps: Dep[];
}

export interface DataRow {
    id: string;
    what: string;
    where: string;
    size: number | null;
    tone: string;
    backup: string;
}

export interface Risk {
    id: string;
    severity: string;
    title: string;
    detail: string;
    action: string | null;
    href: string | null;
    kind: string;
    ask: string | null;
}

export interface Good {
    id: string;
    text: string;
}

export interface About {
    id: number;
    name: string;
    provider: string | null;
    plan: string | null;
    region: string | null;
    city: string | null;
    country: string | null;
    os: string | null;
    cpus: number | null;
    memory: number | null;
    environment: string;
    bootedAt: string | null;
    upDays: number | null;
    proxy: string | null;
    tunnel: boolean;
}

export interface Facts {
    machine: About;
    sites: string[];
    services: ReadmeService[];
    wiring: Wiring;
    open: number[] | null;
    data: DataRow[];
    risks: Risk[];
    good: Good[];
}

interface Link {
    app: string;
    id: string;
    name: string;
    logo: string | null;
    port: number | null;
    machine: { id: number; name: string } | null;
    private: boolean;
}

const isRecord = (v: unknown): v is Raw => typeof v === 'object' && v !== null && !Array.isArray(v);
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);
const isNumeric = (v: unknown): boolean => (typeof v === 'number' && Number.isFinite(v)) || (typeof v === 'string' && /^\s*[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?\s*$/.test(v));
/** PHP's `?:` truthiness for the strings and nulls stored here. */
const truthy = (v: unknown): boolean => !(v === null || v === undefined || v === false || v === '' || v === '0' || v === 0);
const filled = (v: unknown): boolean => !(v === null || v === undefined || (typeof v === 'string' && v.trim() === '') || (Array.isArray(v) && v.length === 0));

function list(v: unknown): unknown[] {
    if (Array.isArray(v)) return v;
    return isRecord(v) ? Object.values(v) : [];
}

function unique<T>(items: T[]): T[] {
    return [...new Set(items)];
}

/** PHP 8 `<=>` for the scalars and arrays compared here. */
function spaceship(a: unknown, b: unknown): number {
    if (Array.isArray(a) && Array.isArray(b)) {
        if (a.length !== b.length) return a.length < b.length ? -1 : 1;
        for (let i = 0; i < a.length; i++) {
            const c = spaceship(a[i], b[i]);
            if (c !== 0) return c;
        }
        return 0;
    }
    if (typeof a === 'boolean' || typeof b === 'boolean') return Number(Boolean(a)) - Number(Boolean(b));
    if (typeof a === 'number' && typeof b === 'number') return a < b ? -1 : a > b ? 1 : 0;
    const sa = String(a);
    const sb = String(b);
    if (isNumeric(sa) && isNumeric(sb)) return Math.sign(Number(sa) - Number(sb));
    return Math.sign(Buffer.compare(Buffer.from(sa), Buffer.from(sb)));
}

/** Collection::sortBy($callback)->first(): the smallest by the key, the earliest of equals. */
function firstBy<T>(items: T[], key: (item: T) => unknown[]): T | null {
    return [...items].sort((a, b) => spaceship(key(a), key(b)))[0] ?? null;
}

/** basename() of a mount path. */
function basename(path: string): string {
    const trimmed = path.replace(/\/+$/, '');
    return trimmed.slice(trimmed.lastIndexOf('/') + 1);
}

/** strtolower(): ASCII only, like PHP 8. */
function lower(s: string): string {
    return s.replace(/[A-Z]/g, (c) => c.toLowerCase());
}

function ucfirst(s: string): string {
    return s.replace(/^[a-z]/, (c) => c.toUpperCase());
}

/** ltrim($s, '*.'). */
function ltrimStarDot(s: string): string {
    return s.replace(/^[*.]+/, '');
}

export class ReadmeFacts {
    static readonly phpClass = 'App\\Support\\Machines\\Readme\\ReadmeFacts';

    private static readonly HOW: Record<string, string> = {
        systemd: 'system',
        docker: 'docker',
        compose: 'docker',
        pm2: 'pm2',
        supervisor: 'supervisor',
        screen: 'screen',
        cron: 'cron',
        manual: 'manual',
    };

    private static readonly WEB_KINDS = ['proxy', 'web_server'];

    private static readonly MAX_RISKS_PER_SOURCE = 3;

    constructor(
        private readonly health: WorkspaceHealth = new WorkspaceHealth(),
        private readonly projects: ProjectFacts = new ProjectFacts(),
    ) {}

    async build(machine: Machine): Promise<Facts> {
        await machine.loadMissing('workspace', 'backupDestination');
        const deploys = await this.deploys(machine);
        const sites = ExistingSites.all(machine);
        const services = await this.services(machine, deploys, sites);
        const wiring = await this.wiring(machine, services, sites, deploys);

        const ids = unique([
            ...(wiring.entry === null ? [] : [wiring.entry.id]),
            ...wiring.apps.filter((a) => a.routed).map((a) => a.id),
            ...wiring.apps.map((a) => a.id),
            ...wiring.deps.map((d) => d.id),
        ]);
        const order = new Map(ids.map((id, i) => [id, i]));
        services.sort((a, b) =>
            spaceship(
                [order.get(a.id) ?? Number.MAX_SAFE_INTEGER, a.kind === 'site' ? 1 : 0, lower(a.name)],
                [order.get(b.id) ?? Number.MAX_SAFE_INTEGER, b.kind === 'site' ? 1 : 0, lower(b.name)],
            ),
        );

        return {
            machine: await this.about(machine),
            sites: this.siteNames(deploys, sites),
            services,
            wiring,
            open: await this.open(machine),
            data: await this.data(machine, services, wiring),
            risks: await this.risks(machine),
            good: await this.good(machine),
        };
    }

    private async about(machine: Machine): Promise<About> {
        const facts = isRecord(machine.facts) ? machine.facts : {};
        const hosting = isRecord(facts.hosting) ? facts.hosting : {};
        const region = truthy(machine.region) ? (machine.region as string) : typeof hosting.region === 'string' ? hosting.region : null;
        const place = RegionPlaces.of(region, typeof hosting.zone === 'string' ? hosting.zone : null);
        const booted = isNumeric(facts.boot_ts) && intval(facts.boot_ts) > 0 ? Carbon.createFromTimestamp(intval(facts.boot_ts)) : null;
        const provider = machine.provider !== '' && machine.provider !== 'Other' ? (machine.provider ?? null) : null;

        return {
            id: machine.id,
            name: machine.name,
            provider,
            plan: truthy(machine.tier) ? (machine.tier as string) : typeof hosting.instance_type === 'string' && hosting.instance_type !== '' ? hosting.instance_type : null,
            region,
            city: place?.city ?? null,
            country: place?.country ?? null,
            os: ReadmeFacts.system(machine),
            cpus: isInt(facts.cpu_cores) ? facts.cpu_cores : null,
            memory: isInt(facts.memory_bytes) ? facts.memory_bytes : null,
            environment: machine.environment,
            bootedAt: booted?.toIso8601String() ?? null,
            upDays: booted === null || booted.isFuture() ? null : Math.floor(booted.diffInDays(now())),
            proxy: machine.proxy ?? null,
            tunnel: (machine.tunnel?.state ?? null) === 'running',
        };
    }

    static system(machine: Machine): string | null {
        const release = (machine.os_release ?? {}) as Raw;
        const facts = isRecord(machine.facts) ? machine.facts : {};
        const name = typeof facts.os === 'string' && facts.os !== '' ? facts.os : null;
        const version =
            typeof release.version_id === 'string' && release.version_id !== ''
                ? release.version_id
                : typeof facts.os_version === 'string'
                  ? facts.os_version.replace(/^(\d+(?:\.\d+)?).*$/, '$1')
                  : null;
        if (name === null) return typeof release.pretty_name === 'string' && release.pretty_name !== '' ? release.pretty_name : null;

        return `${name} ${version ?? ''}`.trim();
    }

    private async deploys(machine: Machine): Promise<Map<string, DaemonJob>> {
        const found = new Map<string, DaemonJob>();
        const jobs = await DaemonJob.query()
            .where('machine_id', machine.id)
            .where('kind', 'deploy')
            .where('state', 'succeeded')
            .latest()
            .limit(200)
            .select('id', 'service', 'command', 'created_at')
            .get();
        for (const job of jobs) {
            if (typeof job.service === 'string' && !found.has(job.service)) found.set(job.service, job);
        }

        return found;
    }

    private static jobOf(job: DaemonJob | null | undefined): Raw {
        const spec = (job?.command as Raw | null | undefined)?.job;
        return isRecord(spec) ? spec : {};
    }

    private async services(machine: Machine, deploys: Map<string, DaemonJob>, sites: Site[]): Promise<ReadmeService[]> {
        const nodes = await ProjectNode.query().where('machine_id', machine.id).with('project').get();
        const projects = new Map<string, ProjectNode>();
        for (const node of nodes) projects.set(node.name, node);
        const rows: ReadmeService[] = [];
        const exported = await WorkspaceExport.services(machine);
        for (const service of exported) {
            const details = isRecord(service.details) ? service.details : {};
            const app = typeof service.app === 'string' ? service.app : null;
            const compose = typeof details.compose_project === 'string' ? details.compose_project : null;
            const node = app !== null ? (projects.get(app) ?? null) : compose !== null && compose.startsWith('serveros-') ? (projects.get(compose.slice(9)) ?? null) : null;
            const deploy = app !== null ? (deploys.get(app) ?? null) : null;
            const job = ReadmeFacts.jobOf(deploy);
            let ports = ReadmeFacts.ports(service.ports ?? []);
            if (ports.length === 0 && isNumeric(job.port)) ports = [intval(job.port)];
            if (ports.length === 0 && node !== null && !node.isApp()) {
                const port = ReadmeFacts.jobOf(await Placement.latestDeploy(machine, node.name)).port ?? null;
                if (port !== null && isNumeric(port)) ports = [intval(port)];
            }
            const push = app !== null ? DeployOnPush.setting(machine, app) : null;
            const framework = deploy !== null ? (this.projects.kindOf(deploy)?.slug ?? null) : null;
            const image = typeof details.image === 'string' && details.image !== '' ? details.image : null;
            const roots: string[] = [];
            for (const site of sites) {
                if (ExistingSites.ties(service, site)) roots.push(...site.roots);
            }
            const project = node === null ? null : ((await node.related<Project | null>('project'))?.name ?? null);

            rows.push({
                id: ServiceLabels.identity(service),
                key: String(service.key),
                name: ServiceLabels.for(machine, service) ?? (node !== null && app === null ? node.name : ServiceLabels.display(machine, service)),
                kind: node?.kind ?? (app !== null ? 'app' : String(service.kind ?? 'other')),
                how: ReadmeFacts.HOW[String(service.manager ?? '')] ?? 'other',
                ports,
                status: String(service.status ?? 'unknown'),
                logo: framework ?? node?.template ?? image ?? ServiceLabels.display(machine, service),
                iconUrl: typeof service.icon === 'string' ? service.icon : null,
                image,
                app,
                framework,
                repo: DeployOnPush.repoName(typeof job.repo === 'string' ? job.repo : null),
                branch: push !== null && push.on ? push.branch : null,
                deploysOnPush: push !== null && push.on,
                domains: ReadmeFacts.domains(job.domains ?? []),
                project,
                roots: unique(roots),
            });
        }

        for (const site of sites) {
            if (site.server === 'log' || site.roots.length === 0 || site.ports.length > 0 || site.apps.length > 0 || site.sockets.length > 0 || site.catchAll) continue;
            if (exported.some((service) => ExistingSites.ties(service, site))) continue;
            rows.push({
                id: `site:${site.site}`,
                key: null,
                name: site.names[0] ?? site.site,
                kind: 'site',
                how: `site:${site.server}`,
                ports: [],
                status: 'running',
                logo: null,
                iconUrl: null,
                image: null,
                app: null,
                framework: null,
                repo: null,
                branch: null,
                deploysOnPush: false,
                domains: site.names.filter((name) => ReadmeFacts.isDomain(name)),
                project: null,
                roots: site.roots,
            });
        }

        return rows;
    }

    private async wiring(machine: Machine, services: ReadmeService[], sites: Site[], _deploys: Map<string, DaemonJob>): Promise<Wiring> {
        const byId = new Map(services.map((s) => [s.id, s]));
        const raw = new Map<string, Raw>();
        for (const service of await WorkspaceExport.services(machine)) raw.set(ServiceLabels.identity(service), service);
        const web = services.filter(
            (s) => s.kind !== 'site' && (ReadmeFacts.WEB_KINDS.includes(s.kind) || ExistingSites.serverOf(raw.get(s.id) ?? {}) !== null),
        );
        const candidates = web.filter((s) => s.ports.some((p) => p === 80 || p === 443) || sites.some((site) => ExistingSites.serves(raw.get(s.id) ?? {}, site)));
        const entry = firstBy(candidates, (s) => [
            machine.proxy !== null && machine.proxy !== undefined && lower(`${s.name} ${s.key ?? ''}`).includes(machine.proxy) ? 0 : 1,
            s.ports.includes(443) ? 0 : 1,
            s.status === 'running' ? 0 : 1,
        ]);

        const apps: WiredApp[] = [];
        const routed = new Set<string>();
        if (entry !== null) {
            for (const service of services) {
                if (service.id === entry.id || (service.kind === 'site' && !service.how.startsWith('site:'))) continue;
                const tied =
                    service.kind === 'site'
                        ? true
                        : (service.app !== null && service.domains.length > 0) ||
                          sites.some((site) => ExistingSites.serves(raw.get(entry.id) ?? {}, site) && ExistingSites.ties(raw.get(service.id) ?? {}, site));
                if (tied) routed.add(service.id);
            }
        }

        const links = await this.links(machine);
        const outside = await this.outside(machine, byId);
        const linkedApps = unique([...links.map((link) => link.app), ...outside.map((link) => link.app)]);
        for (const service of services) {
            if (entry !== null && service.id === entry.id) continue;
            const isRouted = routed.has(service.id);
            const linked = linkedApps.includes(service.id);
            if (!isRouted && !linked) continue;
            apps.push({
                id: service.id,
                name: service.name,
                logo: service.kind === 'site' ? null : service.logo,
                port: service.kind === 'site' ? null : (service.ports[0] ?? null),
                note: service.kind === 'site' ? 'static' : null,
                routed: isRouted,
            });
        }

        const appIds = apps.map((a) => a.id);
        const deps = new Map<string, Dep>();
        for (const link of links) {
            if (!appIds.includes(link.app) || appIds.includes(link.id)) continue;
            const known = deps.get(link.id);
            if (known !== undefined) {
                known.from.push(link.app);
                continue;
            }
            const local = link.machine === null ? (byId.get(link.id) ?? null) : null;
            deps.set(link.id, {
                id: link.id,
                name: local?.name ?? link.name,
                logo: local?.logo ?? link.logo,
                port: local?.ports[0] ?? link.port,
                note: null,
                machine: link.machine,
                from: [link.app],
                private: link.private,
            });
        }
        for (const link of outside) {
            if (!appIds.includes(link.app)) continue;
            const known = deps.get(link.dep.id);
            if (known !== undefined) known.from.push(link.app);
            else deps.set(link.dep.id, { ...link.dep, from: [link.app] });
        }
        // This machine's own, then other machines', then the ones outside every machine.
        const place = (dep: Dep): number => (dep.external !== undefined ? 2 : dep.machine === null ? 0 : 1);
        const sortedDeps = [...deps.values()].sort((a, b) => spaceship([place(a), a.name], [place(b), b.name]));

        let state = 'live';
        if (entry !== null && entry.status !== 'running') state = 'down';

        return {
            entry:
                entry === null
                    ? null
                    : {
                          id: entry.id,
                          name: entry.name,
                          logo: entry.logo,
                          port: entry.ports.includes(443) ? 443 : (entry.ports[0] ?? null),
                          note: null,
                          state,
                      },
            apps,
            deps: sortedDeps.map((dep) => ({ ...dep, from: unique(dep.from) })),
        };
    }

    private async links(machine: Machine): Promise<Link[]> {
        const apps = await ProjectNode.query().where('machine_id', machine.id).where('kind', 'app').get();
        if (apps.length === 0) return [];
        const links = await ProjectLink.query()
            .whereIn(
                'app_node_id',
                apps.map((node) => node.id),
            )
            .with('resource.machine', 'app')
            .get();
        const projectIds = unique(links.map((link) => link.project_id));
        const networks = await ProjectMachine.query().whereIn('project_id', projectIds).where('state', 'up').select('project_id', 'machine_id').get();

        const found: Link[] = [];
        for (const link of links) {
            const resource = await link.related<ProjectNode>('resource');
            const resourceMachine = await resource.related<Machine>('machine');
            if (resourceMachine.workspace_id !== machine.workspace_id) continue;
            const appId = await this.nodeService(machine, await link.related<ProjectNode>('app'));
            if (appId === null) continue;
            const here = resource.machine_id === machine.id;
            const id = here ? ((await this.nodeService(machine, resource)) ?? `node:${resource.id}`) : `node:${resource.id}`;
            const port = ReadmeFacts.jobOf(await Placement.latestDeploy(resourceMachine, resource.name)).port ?? null;
            found.push({
                app: appId,
                id,
                name: resource.name,
                logo: resource.template ?? resource.kind,
                port: isNumeric(port) ? intval(port) : null,
                machine: here ? null : { id: resource.machine_id, name: resourceMachine.name },
                private:
                    !here &&
                    networks.some((m) => m.project_id === link.project_id && m.machine_id === machine.id) &&
                    networks.some((m) => m.project_id === link.project_id && m.machine_id === resource.machine_id),
            });
        }

        return found;
    }

    /** The external services that services here were linked to (by hand), for the services still running. */
    private async outside(machine: Machine, byId: Map<string, ReadmeService>): Promise<{ app: string; dep: Omit<Dep, 'from'> }[]> {
        const links = await ExternalServiceLink.query().where('machine_id', machine.id).orderBy('id').get();
        if (links.length === 0) return [];
        const services = new Map(
            (
                await ExternalService.query()
                    .where('workspace_id', machine.workspace_id)
                    .whereIn('id', unique(links.map((link) => link.external_service_id)))
                    .get()
            ).map((service) => [service.id, service]),
        );
        const workspace = await machine.related<Workspace>('workspace');
        const found: { app: string; dep: Omit<Dep, 'from'> }[] = [];
        for (const link of links) {
            const service = services.get(link.external_service_id);
            if (service === undefined || !byId.has(link.service)) continue;
            found.push({
                app: link.service,
                dep: {
                    id: `external:${service.id}`,
                    name: service.name,
                    logo: service.logo,
                    port: null,
                    note: null,
                    machine: null,
                    private: false,
                    external: {
                        id: service.id,
                        kind: service.kind,
                        provider: service.provider,
                        iconUrl: service.iconUrl(),
                        href: workspace.url(`/external-services/${service.id}`),
                    },
                },
            });
        }

        return found;
    }

    private async nodeService(machine: Machine, node: ProjectNode): Promise<string | null> {
        for (const service of await WorkspaceExport.services(machine)) {
            if ((service.app ?? null) === node.name) return ServiceLabels.identity(service);
        }
        const containers = Placement.containers(machine, node.name);

        return containers.length === 0 ? null : ServiceLabels.identity(containers[0]);
    }

    private siteNames(deploys: Map<string, DaemonJob>, sites: Site[]): string[] {
        const names: string[] = [];
        for (const job of deploys.values()) names.push(...ReadmeFacts.domains(ReadmeFacts.jobOf(job).domains ?? []));
        for (const site of sites) {
            if (!site.catchAll && site.server !== 'log') names.push(...site.names.filter((name) => ReadmeFacts.isDomain(name)));
        }

        return unique(names.map(lower));
    }

    private async open(machine: Machine): Promise<number[] | null> {
        const view = Firewall.view(machine);
        const listeners = (machine.inventory as Raw | null)?.listeners ?? [];
        if (view === null || ((Array.isArray(listeners) || isRecord(listeners)) && list(listeners).length === 0)) return null;
        const open: number[] = [];
        for (const port of view.ports) {
            if (Firewall.REACHABLE.includes(port.exposure)) open.push(port.port);
        }
        open.sort((a, b) => a - b);

        return unique(open);
    }

    private async data(machine: Machine, services: ReadmeService[], wiring: Wiring): Promise<DataRow[]> {
        const rows: DataRow[] = [];
        const raw = new Map<string, Raw>();
        for (const service of await WorkspaceExport.services(machine)) raw.set(ServiceLabels.identity(service), service);
        const backups = new Map<string, Backup[]>();
        const found = await Backup.query()
            .where('machine_id', machine.id)
            .whereNotIn('trigger', ['pre-restore', 'pre-deploy'])
            .whereIn('state', ['succeeded', 'failed'])
            .latest('id')
            .limit(500)
            .select('id', 'service', 'state', 'bytes', 'created_at', 'finished_at')
            .get();
        for (const backup of found) {
            const group = backups.get(backup.service) ?? [];
            group.push(backup);
            backups.set(backup.service, group);
        }
        const scheduled = machine.backup_schedule !== 'off' && machine.backup_destination_id !== null && machine.backup_destination_id !== undefined;
        const destination = (await machine.related<BackupDestination | null>('backupDestination'))?.name ?? null;
        const covered: string[] = [];

        const volumes = machine.volumes().filter((volume) => volume.mount !== '/');
        for (const service of services) {
            const source = raw.get(service.id);
            if (source === undefined) continue;
            const details = isRecord(source.details) ? source.details : {};
            const mounts = ReadmeFacts.mounts(String(details.mounts ?? ''));
            const dataDir = typeof source.data_dir === 'string' && source.data_dir !== '' ? source.data_dir : null;
            if (mounts.length === 0 && dataDir === null && !['database', 'cache', 'storage'].includes(service.kind)) continue;
            const last = (service.key === null ? undefined : backups.get(service.key))?.[0] ?? null;
            const backable = (details.managed ?? null) === 'true' && (details.backup ?? null) !== 'none';
            let tone: string;
            let text: string;
            if (last?.state === 'failed') [tone, text] = ['bad', ReadmeFacts.t('The last backup failed')];
            else if (last !== null && scheduled && backable) [tone, text] = ['good', this.scheduleText(machine, destination, last)];
            else if (last !== null) [tone, text] = ['good', ReadmeFacts.t('Copied :time', { time: (last.finished_at ?? last.created_at)?.diffForHumans() ?? '' })];
            else if (service.kind === 'cache') [tone, text] = ['none', ReadmeFacts.t('Not backed up, it’s a cache')];
            else if (scheduled && backable) [tone, text] = ['warn', ReadmeFacts.t('Waiting for its first backup')];
            else [tone, text] = ['warn', ReadmeFacts.t('Not backed up')];

            const paths: (string | null)[] = mounts.length > 0 ? mounts : [dataDir];
            paths.forEach((path, i) => {
                const volume = path === null ? null : (volumes.find((v) => path === v.mount || path.startsWith(`${v.mount.replace(/\/+$/, '')}/`)) ?? null);
                if (path !== null) covered.push(path);
                rows.push({
                    id: service.id + (i > 0 ? `#${i}` : ''),
                    what: volume !== null && path === volume.mount ? ucfirst(basename(volume.mount).replace(/[-_]/g, ' ')) : service.name,
                    where: path ?? (service.how === 'docker' ? ReadmeFacts.t('Inside its container') : '–'),
                    size:
                        volume !== null && path === volume.mount
                            ? volume.used
                            : isNumeric(details.data_bytes)
                              ? intval(details.data_bytes)
                              : last?.state === 'succeeded'
                                ? (last.bytes ?? null)
                                : null,
                    tone,
                    backup: text,
                });
            });
        }

        for (const volume of machine.volumes()) {
            if (volume.mount === '/' || covered.some((path) => path === volume.mount || path.startsWith(`${volume.mount.replace(/\/+$/, '')}/`))) continue;
            rows.push({
                id: `volume:${volume.mount}`,
                what: ucfirst(basename(volume.mount).replace(/[-_]/g, ' ')),
                where: volume.mount,
                size: volume.used,
                tone: 'warn',
                backup: ReadmeFacts.t('Not in any backup'),
            });
        }

        const machineIds = unique(wiring.deps.map((dep) => dep.machine?.id ?? null).filter((id): id is number => id !== null && id !== 0));
        const machines = new Map((await Machine.query().whereIn('id', machineIds).get()).map((m) => [m.id, m]));
        for (const dep of wiring.deps) {
            const other = dep.machine === null ? null : (machines.get(dep.machine.id) ?? null);
            if (other === null) continue;
            const backedUp = other.backup_schedule !== 'off' && other.backup_destination_id !== null && other.backup_destination_id !== undefined;
            rows.push({
                id: dep.id,
                what: dep.name,
                where: ReadmeFacts.t(':name on :machine', { name: dep.name, machine: other.name }),
                size: null,
                tone: backedUp ? 'good' : 'warn',
                backup: backedUp ? ReadmeFacts.t('With :machine’s backups', { machine: other.name }) : ReadmeFacts.t(':machine isn’t backed up', { machine: other.name }),
            });
        }

        for (const service of services) {
            if (service.repo === null || rows.some((row) => row.id === service.id)) continue;
            rows.push({
                id: service.id,
                what: service.name,
                where: service.roots[0] ?? service.repo,
                size: null,
                tone: 'good',
                backup: ReadmeFacts.t('In git, :repo', { repo: service.repo }),
            });
        }

        return rows;
    }

    private scheduleText(machine: Machine, destination: string | null, last: Backup): string {
        const when = (last.finished_at ?? last.created_at)?.diffForHumans() ?? '';
        if (machine.backup_schedule === 'weekly') {
            return destination === null
                ? ReadmeFacts.t('Every week, last :time', { time: when })
                : ReadmeFacts.t('Every week to :destination, last :time', { destination, time: when });
        }

        return destination === null
            ? ReadmeFacts.t('Every day, last :time', { time: when })
            : ReadmeFacts.t('Every day to :destination, last :time', { destination, time: when });
    }

    private async risks(machine: Machine): Promise<Risk[]> {
        const workspace = await machine.related<Workspace>('workspace');
        const base = workspace.url(`/machines/${machine.id}`);
        const risks: Risk[] = [];

        const findings = await MachineVulnerability.query().where('machine_id', machine.id).whereNull('resolved_at').with('vulnerability').get();
        const groups = new Map<string, MachineVulnerability[]>();
        for (const finding of findings) {
            const group = groups.get(finding.source) ?? [];
            group.push(finding);
            groups.set(finding.source, group);
        }
        const order = new Map((Vulnerability.SEVERITIES as readonly string[]).map((severity, i) => [severity, i]));
        const summaries: { package: string; rank: number; severity: string; count: number; exploited: number; fixed: boolean }[] = [];
        for (const [source, group] of groups) {
            const seen = new Set<number>();
            const found: Vulnerability[] = [];
            for (const finding of group) {
                const vulnerability = await finding.related<Vulnerability | null>('vulnerability');
                if (vulnerability && !seen.has(vulnerability.id)) {
                    seen.add(vulnerability.id);
                    found.push(vulnerability);
                }
            }
            const levelOf = (v: Vulnerability) => order.get(v.severity) ?? 9;
            const level = found.length === 0 ? 0 : Math.min(...found.map(levelOf));
            summaries.push({
                package: source,
                rank: found.length === 0 ? 0 : Math.min(...found.map((v) => v.rank())),
                severity: (Vulnerability.SEVERITIES as readonly string[])[level] ?? 'unknown',
                count: found.filter((v) => levelOf(v) === level).length,
                exploited: found.filter((v) => v.exploited === true).length,
                fixed: group.some((f) => filled(f.fixed_by)),
            });
        }
        const packages = summaries
            .filter((p) => p.exploited > 0 || (Vulnerability.ALERTING as readonly string[]).includes(p.severity))
            .sort((a, b) => spaceship([a.rank, -a.count, a.package], [b.rank, -b.count, b.package]))
            .slice(0, ReadmeFacts.MAX_RISKS_PER_SOURCE);
        for (const p of packages) {
            const bugs =
                p.count === 1
                    ? ReadmeFacts.t(':package has 1 :severity bug', { package: p.package, severity: ReadmeFacts.t(p.severity) })
                    : ReadmeFacts.t(':package has :count :severity bugs', { package: p.package, count: p.count, severity: ReadmeFacts.t(p.severity) });
            const updates = machine.security_updates_count ?? 0;
            risks.push({
                id: `security-${p.package}`,
                severity: p.exploited > 0 ? 'urgent' : 'fix',
                title:
                    p.exploited === 1
                        ? ReadmeFacts.t(':bugs, and one is being exploited.', { bugs })
                        : p.exploited > 1
                          ? ReadmeFacts.t(':bugs, and :count are being exploited.', { bugs, count: p.exploited })
                          : `${bugs}.`,
                detail:
                    p.fixed && updates > 0
                        ? updates === 1
                            ? ReadmeFacts.t('The fix is in the security update waiting for :machine.', { machine: machine.name })
                            : ReadmeFacts.t('The fix is in the :count security updates waiting for :machine.', { count: updates, machine: machine.name })
                        : p.fixed
                          ? ReadmeFacts.t('An update that fixes it is waiting for :machine.', { machine: machine.name })
                          : ReadmeFacts.t('There’s no fix from :os yet. ServerOS checks again every 15 minutes.', { os: ReadmeFacts.system(machine) ?? ReadmeFacts.t('the system') }),
                action: p.fixed ? ReadmeFacts.t('Install updates') : ReadmeFacts.t('See updates'),
                href: `${base}/system-updates`,
                kind: p.fixed ? 'updates' : 'link',
                ask: null,
            });
        }

        for (const issue of await this.health.aboutMachine(machine)) {
            risks.push({
                id: issue.id,
                severity: issue.severity === WorkspaceHealth.CRITICAL ? 'urgent' : issue.severity === WorkspaceHealth.WARNING ? 'fix' : 'notice',
                title: `${issue.title.replace(/\.+$/, '')}.`,
                detail: issue.detail.split(/(?<=[.!?])\s+/u)[0] ?? issue.detail,
                action: issue.action,
                href: workspace.url(issue.href),
                kind: 'link',
                ask: issue.ask,
            });
        }

        const fixes = await AgentFix.query()
            .where('machine_id', machine.id)
            .where('state', 'needs_approval')
            .latest()
            .limit(ReadmeFacts.MAX_RISKS_PER_SOURCE)
            .select('id', 'title')
            .get();
        for (const fix of fixes) {
            risks.push({
                id: `fix-${fix.id}`,
                severity: 'fix',
                title: ReadmeFacts.t('A fix is waiting for your approval.'),
                detail: fix.title ?? ReadmeFacts.t('An agent found a fix and is waiting for you to approve it.'),
                action: ReadmeFacts.t('Review'),
                href: route('workspace.fixes.index', { workspace: workspace.slug, fix: fix.id }),
                kind: 'link',
                ask: null,
            });
        }

        const untested = await this.neverRestored(machine);
        if (untested.length > 0) {
            const names =
                untested.length <= 3
                    ? ReadmeFacts.list(untested)
                    : ReadmeFacts.t(':first, :second and :count more', { first: untested[0], second: untested[1], count: untested.length - 2 });
            risks.push({
                id: `restore-${machine.id}-never`,
                severity: 'fix',
                title: ReadmeFacts.t('The backups of :names have never been restored.', { names }),
                detail: ReadmeFacts.t('They’re copied, but a test restore is what proves a copy works.'),
                action: ReadmeFacts.t('Test a restore'),
                href: `${base}/backups`,
                kind: 'link',
                ask: null,
            });
        }

        const rank: Record<string, number> = { urgent: 0, fix: 1, notice: 2 };
        risks.sort((a, b) => rank[a.severity] - rank[b.severity]);

        return risks;
    }

    private async neverRestored(machine: Machine): Promise<string[]> {
        const copied = await Backup.query()
            .where('machine_id', machine.id)
            .where('state', 'succeeded')
            .whereNotIn('trigger', ['pre-restore', 'pre-deploy'])
            .distinct()
            .pluck<string>('service_name', 'service');
        if (Object.keys(copied).length === 0) return [];
        const restored = await Backup.query().where('machine_id', machine.id).where('restore_state', 'succeeded').distinct().pluck<string>('service');
        const names: string[] = [];
        const services = new Map<string, Raw>();
        for (const service of await WorkspaceExport.services(machine)) services.set(String(service.key), service);
        for (const key of Object.keys(copied)) {
            const service = services.get(key);
            if (!restored.includes(key) && service !== undefined) names.push(ServiceLabels.display(machine, service));
        }

        return names;
    }

    private async good(machine: Machine): Promise<Good[]> {
        const good: Good[] = [];
        const open = await this.open(machine);
        const view: FirewallView | null = Firewall.view(machine);
        if (open !== null && open.length > 0 && view !== null && view.supported && view.active && Firewall.exposedDatabases(machine, view).length === 0 && open.length <= 4) {
            good.push({
                id: 'ports',
                text:
                    open.length === 1
                        ? ReadmeFacts.t('Only port :ports is open to the internet.', { ports: String(open[0]) })
                        : ReadmeFacts.t('Only ports :ports are open to the internet.', { ports: ReadmeFacts.list(open.map(String)) }),
            });
        }

        const security = isRecord(machine.facts) && isRecord(machine.facts.security) ? machine.facts.security : {};
        const ssh = isRecord(security.ssh) ? security.ssh : null;
        if (ssh !== null && (ssh.password_authentication ?? null) === false && !((ssh.kbd_interactive_authentication ?? null) === true && (ssh.use_pam ?? null) === true)) {
            good.push({ id: 'ssh-keys', text: ReadmeFacts.t('SSH only takes keys, not passwords.') });
        }
        const people = await MachineSshAccess.query().where('machine_id', machine.id).where('state', MachineSshAccess.ACTIVE).count();
        if (people > 0) {
            good.push({
                id: 'ssh-access',
                text:
                    people === 1
                        ? ReadmeFacts.t('SSH access is given and taken back in ServerOS. 1 person has it now.')
                        : ReadmeFacts.t('SSH access is given and taken back in ServerOS. :count people have it now.', { count: people }),
            });
        }
        if ((security.auto_updates ?? null) === true) good.push({ id: 'auto-updates', text: ReadmeFacts.t('Security updates install on their own.') });

        const last = await Backup.query().where('machine_id', machine.id).where('trigger', 'scheduled').whereIn('state', ['succeeded', 'failed']).latest('id').first();
        const lastAt = last === null ? null : (last.finished_at ?? last.created_at ?? null);
        if (machine.backup_schedule !== 'off' && last?.state === 'succeeded' && lastAt !== null && lastAt.gt(now().subHours(machine.backup_schedule === 'weekly' ? 24 * 8 : 36))) {
            good.push({
                id: 'backups',
                text:
                    machine.backup_schedule === 'weekly'
                        ? ReadmeFacts.t('Backed up every week. The last copy finished :time.', { time: lastAt.diffForHumans() })
                        : ReadmeFacts.t('Backed up every day. The last copy finished :time.', { time: lastAt.diffForHumans() }),
            });
        }
        const restore = await Backup.query().where('machine_id', machine.id).where('restore_state', 'succeeded').whereNotNull('restored_at').latest('restored_at').first();
        if (restore?.restored_at != null) {
            const service = (await WorkspaceExport.services(machine)).find((s) => s.key === restore.service) ?? null;
            good.push({
                id: 'restore',
                text: ReadmeFacts.t('A restore of :name worked :time.', {
                    name: service !== null ? ServiceLabels.display(machine, service) : restore.service_name,
                    time: restore.restored_at.diffForHumans(),
                }),
            });
        }

        const inventory = (machine.inventory ?? {}) as Raw;
        const certificates = list(Array.isArray(inventory.certificates) || isRecord(inventory.certificates) ? inventory.certificates : []).filter(
            (c): c is Raw => isRecord(c) && isNumeric(c.not_after) && intval(c.not_after) > now().getTimestamp(),
        );
        const renewing = certificates.filter((c) => filled(c.renewal ?? null));
        if (renewing.length > 0 && renewing.length === certificates.length) {
            const soonest = Math.min(...renewing.map((c) => Number(c.not_after)));
            const days = Math.round(now().diffInDays(Carbon.createFromTimestamp(Math.trunc(soonest))));
            good.push({ id: 'certificates', text: ReadmeFacts.t('HTTPS certificates renew on their own. The next one is due in :days days.', { days }) });
        } else {
            const soonest = await Monitor.query().where('machine_id', machine.id).where('paused', false).whereNotNull('ssl_expires_at').min('ssl_expires_at');
            if (soonest !== null && soonest !== undefined) {
                const expires = Carbon.parse(String(soonest));
                if (expires.gt(now().addDays(Monitor.SSL_WARN_DAYS))) {
                    good.push({ id: 'certificates', text: ReadmeFacts.t('Its HTTPS certificates are good for :days more days.', { days: Math.floor(now().diffInDays(expires)) }) });
                }
            }
        }

        const monitors = await Monitor.query().where('machine_id', machine.id).where('paused', false).select('id', 'status').get();
        if (monitors.length > 0 && monitors.every((m) => m.status === 'up')) {
            good.push({
                id: 'monitors',
                text: monitors.length === 1 ? ReadmeFacts.t('Its monitor is up.') : ReadmeFacts.t('All :count of its monitors are up.', { count: monitors.length }),
            });
        }

        const about = await this.about(machine);
        if (about.upDays !== null && about.upDays >= 1 && machine.isOnline()) {
            good.push({
                id: 'uptime',
                text: about.upDays === 1 ? ReadmeFacts.t('Up for a day without a reboot.') : ReadmeFacts.t('Up for :days days without a reboot.', { days: about.upDays }),
            });
        }

        return good;
    }

    static list(items: string[]): string {
        if (items.length <= 1) return items[0] ?? '';
        const rest = items.slice(0, -1);

        return ReadmeFacts.t(':items and :last', { items: rest.join(', '), last: items[items.length - 1] });
    }

    private static ports(ports: unknown): number[] {
        return Array.isArray(ports) || isRecord(ports) ? unique(list(ports).filter((p): p is number => isInt(p) && p > 0 && p < 65536)) : [];
    }

    private static domains(domains: unknown): string[] {
        return Array.isArray(domains) || isRecord(domains)
            ? list(domains)
                  .map((d) => (typeof d === 'string' ? lower(ltrimStarDot(d)) : ''))
                  .filter((d) => ReadmeFacts.isDomain(d))
            : [];
    }

    private static isDomain(name: string): boolean {
        return /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/i.test(name) && !lower(name).endsWith('.local');
    }

    private static mounts(mounts: string): string[] {
        const paths: string[] = [];
        for (const pair of mounts.split(', ').filter((p) => p !== '' && p !== '0')) {
            const source = pair.split(':')[0];
            if (source !== '' && !source.startsWith('/var/run/') && !source.startsWith('/run/') && !['/etc/localtime', '/etc/timezone'].includes(source)) paths.push(source);
        }

        return unique(paths);
    }

    static t(text: string, replace: Replace = {}): string {
        return __(text, replace);
    }
}
