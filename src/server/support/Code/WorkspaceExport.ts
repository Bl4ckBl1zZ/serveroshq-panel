/**
 * App\Support\Code\WorkspaceExport (app/Support/Code/WorkspaceExport.php): writes a workspace
 * out as the YAML files the "Workspace as code" screens show. Read only: it describes what the
 * panel already knows, and never includes a secret's value, only its name.
 */
import { sql } from 'kysely';
import { Str } from '@/server/laravel/str';
import type { BackupDestination } from '@/server/models/BackupDestination';
import type { Machine } from '@/server/models/Machine';
import type { MachinePolicy } from '@/server/models/MachinePolicy';
import type { Monitor } from '@/server/models/Monitor';
import type { Project } from '@/server/models/Project';
import type { ProjectEnvironment } from '@/server/models/ProjectEnvironment';
import type { ProjectLink } from '@/server/models/ProjectLink';
import type { ProjectNode } from '@/server/models/ProjectNode';
import type { Tag } from '@/server/models/Tag';
import type { Workspace } from '@/server/models/Workspace';
import { AppReleases } from '@/server/support/Deploys/AppReleases';
import { filled, parseUrl } from '@/server/support/Integrations/php';
import { AppSettings } from '@/server/support/Projects/AppSettings';
import { Previews } from '@/server/support/Projects/Previews';
import { isNumeric } from '@/server/support/Projects/ProjectLinks';

export interface ExportFile {
    path: string;
    lines: string[];
}

export interface ExportBuild {
    files: ExportFile[];
    machines: number;
    services: number;
    monitors: number;
    projects: number;
    secrets: number;
    projectPaths: Record<string, string>;
    machinePaths: Map<number, string>;
    machineModels: Machine[];
    projectModels: Project[];
}

type Bag = Record<string, unknown>;

const asList = (value: unknown): unknown[] =>
    value === null || value === undefined ? [] : Array.isArray(value) ? value : typeof value === 'object' ? Object.values(value as Bag) : [value];

/** PHP's <=> on scalars, as sortBy compares them. */
const spaceship = (a: unknown, b: unknown): number => {
    if (typeof a === 'number' && typeof b === 'number') return a < b ? -1 : a > b ? 1 : 0;
    const x = String(a);
    const y = String(b);

    return x < y ? -1 : x > y ? 1 : 0;
};

/** sortBy(fn => [a, b]): arrays compared item by item. */
const byTuple = (a: unknown[], b: unknown[]): number => {
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
        const c = spaceship(a[i], b[i]);
        if (c !== 0) return c;
    }

    return 0;
};

export class WorkspaceExport {
    static readonly HEADER = ["# Written by ServerOS from what's running now.", '# Change it here, or keep using the panel.'];

    /** @param notes comment lines to add at the end of a file, by path */
    static async build(workspace: Workspace, notes: Record<string, string[]> = {}): Promise<ExportBuild> {
        const machines = (await workspace.countedMachines().with('policy', 'tags', 'backupDestination').orderByRaw(sql`lower(name)`).get()) as Machine[];
        const projects = await WorkspaceExport.projects(workspace);
        const monitors = (await workspace.monitors().orderBy('name').get()) as Monitor[];
        const policies = (await workspace.machinePolicies().orderByDesc('is_default').orderBy('name').get()) as MachinePolicy[];
        const fallback = policies.find((policy) => policy.is_default === true) ?? null;

        const files: ExportFile[] = [];
        const used = new Set<string>();
        const path = (folder: string, name: string): string => {
            const base = `${folder}/${WorkspaceExport.fileName(name)}`;
            let found = `${base}.yml`;
            for (let n = 2; used.has(found); n++) found = `${base}-${n}.yml`;
            used.add(found);

            return found;
        };

        let services = 0;
        const machinePaths = new Map<number, string>();
        for (const machine of machines) {
            const running = await WorkspaceExport.services(machine);
            services += running.length;
            machinePaths.set(machine.id, path('machines', machine.name));
            files.push({ path: machinePaths.get(machine.id)!, lines: WorkspaceExport.machineFile(machine, running, fallback) });
        }

        const secrets = new Set<string>();
        const projectPaths: Record<string, string> = {};
        for (const project of projects) {
            projectPaths[project.uid] = path('projects', project.name);
            files.push({ path: projectPaths[project.uid], lines: await WorkspaceExport.projectFile(workspace, project, monitors) });
            for (const app of WorkspaceExport.apps(project)) {
                for (const [name, reference] of Object.entries(await WorkspaceExport.env(project, app))) {
                    if (reference.startsWith('${{ secrets.')) secrets.add(name);
                }
            }
        }

        files.push({ path: 'backups.yml', lines: WorkspaceExport.backupsFile(machines) });
        files.push({ path: 'monitors.yml', lines: WorkspaceExport.monitorsFile(monitors) });
        files.push({ path: 'policies.yml', lines: WorkspaceExport.policiesFile(policies) });
        files.push({ path: 'serveros.yml', lines: WorkspaceExport.rootFile(workspace) });

        return {
            files: WorkspaceExport.annotate(files, notes),
            machines: machines.length,
            services,
            monitors: monitors.length,
            projects: projects.length,
            secrets: secrets.size,
            projectPaths,
            machinePaths,
            machineModels: machines,
            projectModels: projects,
        };
    }

    /** Adds comment lines at the end of files, by path. */
    static annotate(files: ExportFile[], notes: Record<string, string[]>): ExportFile[] {
        return files.map((file) => {
            const extra = notes[file.path] ?? [];

            return extra.length > 0 ? { path: file.path, lines: [...file.lines, '', ...extra] } : file;
        });
    }

    static async projects(workspace: Workspace): Promise<Project[]> {
        return (await workspace.projects().with('nodes.machine', 'environments', 'links.resource').orderByRaw(sql`lower(name)`).get()) as Project[];
    }

    /** One project's file, the one Set up code asks an agent to write. */
    static async projectFile(workspace: Workspace, project: Project, monitors: Monitor[]): Promise<string[]> {
        const repo = await WorkspaceExport.repoOf(project);
        const lines = [...WorkspaceExport.HEADER, 'project: ' + scalar(WorkspaceExport.slug(project.name))];
        if (repo !== null) lines.push('repo: ' + scalar(repo));
        lines.push('environment: ' + scalar(WorkspaceExport.slug(WorkspaceExport.environmentOf(project))));

        const nodes = WorkspaceExport.nodes(project);
        if (nodes.length > 0) {
            lines.push('', 'services:');
            for (const node of nodes) {
                const machine = node.getRelation<Machine>('machine');
                lines.push('  ' + key(node.name) + ':');
                if (node.isApp()) {
                    if (repo !== null) lines.push('    from: repo');
                } else if (node.template !== null && node.template !== undefined) {
                    lines.push('    template: ' + scalar(node.template));
                }
                lines.push('    machine: ' + scalar(machine.name));
                if (node.isApp()) {
                    const spec = await WorkspaceExport.spec(node);
                    const domains = asList(spec.domains).map((domain) => phpStrval(domain)).filter((domain) => domain !== '' && domain !== '0');
                    if (domains.length === 1) lines.push('    domain: ' + scalar(domains[0]));
                    else if (domains.length > 0) lines.push('    domains: [' + domains.map(scalar).join(', ') + ']');
                    if (isNumeric(spec.port ?? null)) lines.push('    port: ' + Math.trunc(Number(spec.port)));
                    const env = await WorkspaceExport.env(project, node);
                    if (Object.keys(env).length > 0) {
                        lines.push('    env:');
                        for (const [name, reference] of Object.entries(env)) lines.push('      ' + key(name) + ': ' + reference);
                    }
                }
                if (node.kind === 'database' && machine.backup_schedule !== 'off') {
                    lines.push('    backups: ' + scalar(String(machine.backup_schedule)));
                }
            }
        }

        const checks = await WorkspaceExport.monitorsOf(project, monitors);
        if (checks.length > 0) {
            lines.push('', 'monitors:');
            for (const check of checks) lines.push('  - ' + scalar(check));
        }

        return lines;
    }

    static async repoOf(project: Project): Promise<string | null> {
        const repo = Previews.settings(project).repo;
        if (repo !== '') return repo;
        for (const app of WorkspaceExport.apps(project)) {
            const found = Previews.repoOf(await WorkspaceExport.spec(app));
            if (found !== null) return found;
        }

        return null;
    }

    static environmentOf(project: Project): string {
        return project.getRelation<ProjectEnvironment[]>('environments')[0]?.name ?? 'Production';
    }

    /** The monitors that check one of a project's addresses: their address names the project. */
    static async monitorsOf(project: Project, monitors: Monitor[]): Promise<string[]> {
        const slug = WorkspaceExport.slug(project.name);
        const domains: string[] = [];
        for (const app of WorkspaceExport.apps(project)) {
            domains.push(...asList((await WorkspaceExport.spec(app)).domains).map((domain) => phpStrval(domain)));
        }

        return monitors
            .filter((monitor) => {
                const host = (parseUrl(String(monitor.url ?? ''))?.host ?? '').toLowerCase();

                return host !== '' && (domains.includes(host) || host.includes(slug));
            })
            .map((monitor) => String(monitor.url ?? ''))
            .sort((a, b) => spaceship(a, b));
    }

    static nodes(project: Project): ProjectNode[] {
        const first = project.getRelation<ProjectEnvironment[]>('environments')[0]?.id;

        return project
            .getRelation<ProjectNode[]>('nodes')
            .filter((node) => node.environment_id === null || node.environment_id === undefined || node.environment_id === first)
            .map((node, index) => ({ node, index }))
            .sort((a, b) => byTuple([a.node.isApp() ? 0 : 1, a.node.name], [b.node.isApp() ? 0 : 1, b.node.name]) || a.index - b.index)
            .map(({ node }) => node);
    }

    static apps(project: Project): ProjectNode[] {
        return WorkspaceExport.nodes(project).filter((node) => node.isApp());
    }

    static async spec(app: ProjectNode): Promise<Bag> {
        const deploy = await AppSettings.lastDeploy(app.getRelation<Machine>('machine'), app.name);
        const job = (deploy?.command as Bag | null | undefined)?.job;

        return job !== null && typeof job === 'object' ? (Array.isArray(job) ? Object.fromEntries(job.map((v, i) => [String(i), v])) : (job as Bag)) : {};
    }

    /**
     * An app's environment as references, never values: a variable a project link sets points at
     * its service, one that looks secret at the workspace's secrets, and the rest at plain variables.
     */
    static async env(project: Project, app: ProjectNode): Promise<Record<string, string>> {
        const raw = (await WorkspaceExport.spec(app)).env;
        const names = (raw !== null && typeof raw === 'object' ? Object.keys(raw as Bag) : raw === null || raw === undefined ? [] : ['0']).sort(phpSortStrings);
        const linked: Record<string, string> = {};
        for (const link of project.getRelation<ProjectLink[]>('links')) {
            if (!(link.app_node_id == app.id && link.state === 'applied')) continue;
            for (const name of asList(link.env)) linked[String(name)] = link.getRelation<ProjectNode>('resource').name;
        }

        const env: Record<string, string> = {};
        for (const name of names) {
            env[name] = Object.prototype.hasOwnProperty.call(linked, name)
                ? '${{ services.' + linked[name] + '.' + name + ' }}'
                : Previews.secret(name)
                  ? '${{ secrets.' + name + ' }}'
                  : '${{ vars.' + name + ' }}';
        }

        return env;
    }

    /** The machine's services as the export lists them: what the panel shows, without hidden ones. */
    static async services(machine: Machine): Promise<Record<string, unknown>[]> {
        return (await AppReleases.visible(machine)).filter((service) => service.key !== undefined && service.key !== null && !(service.hidden ?? false));
    }

    static slug(name: string): string {
        return Str.slug(name) || 'project';
    }

    static fileName(name: string): string {
        return Str.slug(name) || 'unnamed';
    }

    private static machineFile(machine: Machine, services: Record<string, unknown>[], fallback: MachinePolicy | null): string[] {
        const lines = [...WorkspaceExport.HEADER, 'machine: ' + scalar(machine.name)];
        if (filled(machine.provider)) lines.push('provider: ' + scalar(Str.slug(String(machine.provider))));
        if (filled(machine.region)) lines.push('region: ' + scalar(String(machine.region)));
        lines.push('environment: ' + String(machine.environment));
        const tags = machine.getRelation<Tag[]>('tags') ?? [];
        if (tags.length > 0) lines.push('tags: [' + tags.map((tag) => scalar(tag.name)).join(', ') + ']');
        const policy = machine.getRelation<MachinePolicy | null>('policy') ?? fallback;
        if (policy !== null) lines.push('policy: ' + scalar(Str.slug(policy.name)));

        if (services.length > 0) {
            lines.push('', 'services:');
            for (const service of services) {
                const label = service.label;
                lines.push('  ' + key(String(label !== null && label !== undefined && label !== '' && label !== '0' && label !== false ? label : (service.name ?? ''))) + ':');
                if (filled(service.manager ?? null)) lines.push('    runs: ' + scalar(String(service.manager)));
                const details = service.details !== null && typeof service.details === 'object' ? (service.details as Bag) : {};
                if (filled(details.image ?? null)) lines.push('    image: ' + scalar(String(details.image)));
                const ports = asList(service.ports ?? []);
                if (ports.length > 0) lines.push('    ports: [' + ports.map((port) => Math.trunc(Number(port)) || 0).join(', ') + ']');
            }
        }

        return lines;
    }

    private static backupsFile(machines: Machine[]): string[] {
        const lines = [...WorkspaceExport.HEADER];
        const destinations: BackupDestination[] = [];
        for (const machine of machines) {
            const destination = machine.getRelation<BackupDestination | null>('backupDestination');
            if (destination && !destinations.some((d) => d.id === destination.id)) destinations.push(destination);
        }
        if (destinations.length > 0) {
            lines.push('destinations:');
            for (const destination of destinations) {
                lines.push('  ' + key(Str.slug(destination.name)) + ':');
                lines.push('    type: ' + scalar(String(destination.type)));
            }
            lines.push('');
        }
        lines.push('machines:');
        for (const machine of machines) {
            const schedule = machine.backup_schedule === 'off' ? 'none' : String(machine.backup_schedule);
            const destination = machine.getRelation<BackupDestination | null>('backupDestination');
            if (destination !== null && destination !== undefined && schedule !== 'none') {
                lines.push('  ' + key(machine.name) + ':');
                lines.push('    every: ' + scalar(schedule));
                lines.push('    to: ' + scalar(Str.slug(destination.name)));
            } else {
                lines.push('  ' + key(machine.name) + ': ' + scalar(schedule));
            }
        }

        return lines;
    }

    private static monitorsFile(monitors: Monitor[]): string[] {
        if (monitors.length === 0) return [...WorkspaceExport.HEADER, 'monitors: []'];
        const lines = [...WorkspaceExport.HEADER, 'monitors:'];
        for (const monitor of monitors) {
            lines.push('  - name: ' + scalar(monitor.name));
            lines.push(
                '    check: ' +
                    scalar(monitor.url ?? `${monitor.type} ${monitor.host ?? ''}${monitor.port ? ':' + monitor.port : ''}`.replace(/^[ \t\n\r\0\x0B]+|[ \t\n\r\0\x0B]+$/g, '')),
            );
            lines.push('    every: ' + monitor.interval_seconds + 's');
            if (monitor.paused) lines.push('    paused: true');
        }

        return lines;
    }

    private static policiesFile(policies: MachinePolicy[]): string[] {
        if (policies.length === 0) return [...WorkspaceExport.HEADER, 'policies: {}'];
        const lines = [...WorkspaceExport.HEADER, 'policies:'];
        for (const policy of policies) {
            lines.push('  ' + key(Str.slug(policy.name)) + ':');
            if (policy.is_default) lines.push('    default: true');
            lines.push('    updates: ' + scalar(policy.updates));
            lines.push('    discovery: ' + (policy.discovery ? 'true' : 'false'));
            lines.push('    logs: ' + (policy.logs ? 'true' : 'false'));
            lines.push('    security_watch: ' + (policy.security_watch ? 'true' : 'false'));
        }

        return lines;
    }

    private static rootFile(workspace: Workspace): string[] {
        return [
            ...WorkspaceExport.HEADER,
            'workspace: ' + scalar(workspace.slug),
            'name: ' + scalar(workspace.name),
            '',
            'include:',
            '  - machines/*.yml',
            '  - projects/*.yml',
            '  - backups.yml',
            '  - monitors.yml',
            '  - policies.yml',
        ];
    }
}

/** PHP's strval on a decoded JSON value. */
function phpStrval(value: unknown): string {
    if (value === null || value === undefined || value === false) return '';
    if (value === true) return '1';

    return String(value);
}

/** sort($names) on strings: numeric strings compare as numbers, others byte by byte. */
function phpSortStrings(a: string, b: string): number {
    if (isNumeric(a) && isNumeric(b)) return Number(a) - Number(b);

    return a < b ? -1 : a > b ? 1 : 0;
}

function key(name: string): string {
    return /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(name) ? name : JSON.stringify(name);
}

function scalar(value: string): string {
    const plain =
        /^[A-Za-z0-9_./][A-Za-z0-9_./:@ -]*$/.test(value) &&
        !value.endsWith(' ') &&
        !value.endsWith(':') &&
        !value.includes(': ') &&
        !isNumeric(value) &&
        !['true', 'false', 'yes', 'no', 'on', 'off', 'null', '~'].includes(value.toLowerCase());

    return plain ? value : JSON.stringify(value);
}
