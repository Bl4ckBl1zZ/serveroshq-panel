/**
 * App\Support\Machines\MachineFile (app/Support/Machines/MachineFile.php).
 *
 * Everything ServerOS set up on a machine, as one portable file: the apps it
 * deployed (from their last deploy), what it can't set up again elsewhere and
 * why, and the machine's own settings. Setting values, file contents and
 * scheduled commands are never in it, since they can hold secrets.
 *
 *   MachineFile.for(machine);          // the file
 *   MachineFile.apps(machine);         // apps ServerOS deployed there, with their containers' keys
 *   MachineFile.openedPorts(machine);  // ["8080/tcp"]
 */
import { now } from '@/server/laravel/clock';
import { isArray, values } from '@/server/laravel/validation/support';
import { Deploys } from '@/server/mcp/tools/Deploy/Deploys';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import { AppDeploys } from '@/server/support/Deploys/AppDeploys';
import { AppNodes } from '@/server/support/Deploys/AppNodes';
import { AppReleases } from '@/server/support/Deploys/AppReleases';
import { BuildSettings } from '@/server/support/Deploys/BuildSettings';
import { ImageDeploy } from '@/server/support/Deploys/ImageDeploy';
import { ServiceLabels } from '@/server/support/Deploys/ServiceLabels';
import { ScheduledTasks } from '@/server/support/ScheduledTasks';
import { CloudflareTunnel } from './CloudflareTunnel';

type Bag = Record<string, unknown>;

/** A service in a machine's inventory that has a key. */
export type FoundService = Bag & { key: string };

export interface FileApp {
    name: string;
    source: 'image' | 'stack' | 'upload' | 'git';
    repo: string | null;
    commit: string | null;
    image: string | null;
    digest: string | null;
    build: Record<string, string> | null;
    base_dir: unknown;
    dockerfile: unknown;
    compose_file: unknown;
    files: string[];
    env: string[];
    port: number | null;
    domains: string[];
    https: boolean | null;
    health: Bag | null;
    /** how its containers' data is backed up: pg_dumpall, tar… */
    data: string[];
    /** the inventory keys of its containers */
    services: string[];
}

export interface FileCopy {
    name: string;
    machine: string;
    services: string[];
}

const isRecord = (value: unknown): value is Bag => value !== null && typeof value === 'object' && !Array.isArray(value);
const listed = (value: unknown): unknown[] => (isArray(value) ? values(value) : []);
const byString = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** A service's reported details. */
export const detailsOf = (service: Bag): Bag => (isRecord(service.details) ? service.details : {});

/** What the machine's last scan found that has a key. */
export function servicesOn(machine: Machine): FoundService[] {
    return listed(machine.inventory?.services).filter((service): service is FoundService => isRecord(service) && typeof service.key === 'string');
}

/** The `job` part of a daemon job's command: for a deploy, its spec. */
export const specOf = (job: DaemonJob | null): Bag | null => (isRecord(job?.command?.job) ? job.command.job : null);

export class MachineFile {
    static readonly phpClass = 'App\\Support\\Machines\\MachineFile';

    static readonly KIND = 'serveros-machine';

    static readonly VERSION = 1;

    static async for(machine: Machine): Promise<Bag> {
        const apps = await MachineFile.apps(machine);
        const copies = await MachineFile.copies(machine);
        const inApps = [...apps, ...copies].flatMap((app) => app.services);

        return {
            kind: MachineFile.KIND,
            version: MachineFile.VERSION,
            exported_at: now().toIso8601String(),
            machine: await MachineFile.machine(machine),
            apps: apps.map(({ services: _services, ...app }) => app),
            copies: copies.map((copy) => ({ name: copy.name, of_machine: copy.machine })),
            not_moved: MachineFile.notMoved(machine, inApps),
            scheduled: await MachineFile.scheduled(machine),
            firewall: { opened: await MachineFile.openedPorts(machine) },
            // Whether a Cloudflare Tunnel serves the apps; never its token.
            tunnel: CloudflareTunnel.active(machine) ? { provider: 'cloudflare', tunnel_id: machine.tunnel?.tunnel_id ?? null } : null,
        };
    }

    /**
     * Ports ServerOS opened on the machine's firewall and hasn't closed since,
     * like "8080/tcp", from the firewall changes it made.
     */
    static async openedPorts(machine: Machine): Promise<string[]> {
        const rules = new Map<string, string>();
        const jobs = await DaemonJob.query().where('machine_id', machine.id).where('kind', 'firewall_rule').where('state', 'succeeded').orderBy('created_at').get();
        for (const job of jobs) {
            const spec = specOf(job);
            const rule = spec?.rule;
            const action = spec?.action;
            if (typeof rule === 'string' && /^\d{1,5}\/(tcp|udp)$/.test(rule) && (action === 'open' || action === 'close')) rules.set(rule, action);
        }

        return [...rules].filter(([, action]) => action === 'open').map(([rule]) => rule).sort(byString);
    }

    /**
     * Apps ServerOS deployed and still finds on the machine, by name, each
     * with the inventory keys of its containers. Copies of another
     * machine's app aren't among them.
     */
    static async apps(machine: Machine): Promise<FileApp[]> {
        const apps: FileApp[] = [];
        for (const [name, services] of MachineFile.found(machine)) {
            if ((await AppNodes.copyOf(machine, name)) !== null) continue;
            const spec = specOf(await Deploys.lastDeploy(machine, name));
            if (spec !== null) apps.push(await MachineFile.app(machine, name, spec, services));
        }

        return apps;
    }

    /**
     * Copies of apps on other machines that run here. The app's own machine
     * keeps them, so they aren't set up again as apps of their own.
     */
    static async copies(machine: Machine): Promise<FileCopy[]> {
        const copies: FileCopy[] = [];
        for (const [name, services] of MachineFile.found(machine)) {
            const of = await AppNodes.copyOf(machine, name);
            if (of !== null) copies.push({ name, machine: of.machine, services: services.map((s) => s.key) });
        }

        return copies;
    }

    /** What the machine runs for each app, by the app's name. */
    private static found(machine: Machine): [string, FoundService[]][] {
        const found = new Map<string, FoundService[]>();
        for (const service of servicesOn(machine)) {
            const name = MachineFile.appOf(service);
            if (name === null) continue;
            const services = found.get(name);
            if (services === undefined) found.set(name, [service]);
            else services.push(service);
        }

        return [...found].sort(([a], [b]) => byString(a, b));
    }

    private static async app(machine: Machine, name: string, spec: Bag, services: FoundService[]): Promise<FileApp> {
        const repo = typeof spec.repo === 'string' ? spec.repo : '';
        const health = isRecord(spec.health) ? spec.health : null;
        const names = (value: unknown): string[] => (isArray(value) ? Object.keys(value).sort(byString) : []);
        const image = AppDeploys.isImage(spec) ? await MachineFile.image(machine, name, spec) : null;
        const data = new Set<string>();
        for (const service of services) {
            const method = detailsOf(service).backup;
            if (typeof method === 'string' && method !== '' && method !== 'none') data.add(method);
        }

        return {
            name,
            source: image !== null ? 'image' : repo === '' ? 'stack' : Deploys.fromUpload(repo) ? 'upload' : 'git',
            repo: Deploys.publicRepo(repo),
            commit: repo === '' ? null : (await AppDeploys.liveCommit(machine, name, spec)) || null,
            image: image?.reference ?? null,
            digest: image?.digest ?? null,
            build: repo === '' ? null : MachineFile.build(spec),
            base_dir: spec.base_dir ?? null,
            dockerfile: image !== null ? null : (spec.dockerfile ?? null),
            compose_file: spec.compose_file ?? null,
            // An image app's only file is the Dockerfile that names the image.
            files: image !== null ? [] : names(spec.files),
            env: names(spec.env),
            port: spec.port == null ? null : Math.trunc(Number(spec.port)),
            domains: listed(spec.domains).map(String),
            https: spec.https == null ? null : Boolean(spec.https),
            health: health === null ? null : Object.fromEntries(Object.entries(health).filter(([key]) => ['path', 'expected_status', 'timeout_secs', 'retries'].includes(key))),
            data: [...data].sort(byString),
            services: services.map((s) => s.key),
        };
    }

    /** The deploy whose image the app runs now: `spec`, its last one, unless a rollback put an older one back. */
    static async liveImage(machine: Machine, name: string, spec: Bag): Promise<Bag> {
        const live = (await AppReleases.live(machine))[name] ?? null;
        if (live === null || String(spec.commit ?? '').startsWith(live)) return spec;
        const deploys = await DaemonJob.query().where('machine_id', machine.id).where('kind', 'deploy').where('service', name).where('state', 'succeeded').latest().limit(50).get();

        return deploys.map((job) => specOf(job) ?? {}).find((job) => AppDeploys.isImage(job) && String(job.commit ?? '').startsWith(live)) ?? spec;
    }

    /** The image the app runs now, which a rollback may have put back. */
    private static async image(machine: Machine, name: string, spec: Bag): Promise<{ reference: string | null; digest: string | null }> {
        spec = await MachineFile.liveImage(machine, name, spec);
        const found = ImageDeploy.of(spec);
        if (found !== null) return { reference: found.reference.display(), digest: found.digest };
        const image = BuildSettings.fromSpec(spec).image ?? '';
        const at = image.indexOf('@');

        return { reference: (at === -1 ? image : image.slice(0, at)) || null, digest: at === -1 ? null : image.slice(at + 1) };
    }

    /** How the app is built from its code. The values its build reads (build.args) are left out. */
    private static build(spec: Bag): Record<string, string> {
        const build = BuildSettings.fromSpec(spec);
        const settings: Record<string, string | null> = {
            method: build.method,
            target: build.target,
            install_command: build.installCommand,
            build_command: build.buildCommand,
            start_command: build.startCommand,
        };

        return Object.fromEntries(Object.entries(settings).filter((entry): entry is [string, string] => entry[1] !== null));
    }

    private static appOf(service: FoundService): string | null {
        const project = String(detailsOf(service).compose_project ?? '');
        if (project.startsWith('serveros-')) return project.slice('serveros-'.length);

        return project === '' ? (AppReleases.parse(typeof service.name === 'string' ? service.name : null)?.app ?? null) : null;
    }

    static notMoved(machine: Machine, inApps: string[]): { key: string; name: string; kind: string; reason: string }[] {
        return servicesOn(machine)
            .filter((service) => !inApps.includes(service.key))
            .map((service) => {
                const managed = service.managed === true || detailsOf(service).managed === 'true';

                return {
                    key: service.key,
                    name: ServiceLabels.display(machine, service),
                    kind: String(service.kind ?? 'other'),
                    reason: !managed
                        ? 'ServerOS only watches it, so it doesn’t know how it was set up.'
                        : service.origin !== 'created'
                          ? 'It was adopted: ServerOS didn’t set it up, so it can’t set it up again elsewhere.'
                          : 'ServerOS has no deploy of it to repeat.',
                };
            });
    }

    /**
     * Scheduled tasks someone set up on the machine. ServerOS's own are left
     * out, and so are the ones the OS or its packages put there: the
     * destination has its own of those.
     */
    static async scheduled(machine: Machine): Promise<{ kind: string; schedule: string; user: string | null; service: string | null }[]> {
        return (await ScheduledTasks.for(machine))
            .filter((task) => !task.ours && !ScheduledTasks.fromSystem(task))
            .map((task) => ({ kind: task.kind, schedule: task.schedule, user: task.user, service: task.service?.name ?? null }));
    }

    private static async machine(machine: Machine): Promise<Bag> {
        const facts = machine.facts ?? {};

        return {
            name: machine.name,
            environment: machine.environment,
            provider: machine.provider,
            region: machine.region,
            tags: await machine.tags().orderBy('tags.name').pluck('tags.name'),
            os: `${String(facts.os_name ?? facts.os ?? '')} ${String(facts.os_version ?? '')}`.trim() || null,
            arch: facts.arch ?? null,
            cpu_cores: facts.cpu_cores ?? null,
            memory_bytes: facts.memory_bytes ?? null,
            docker_version: facts.docker_version ?? null,
            daemon_version: machine.daemon_version,
            proxy: machine.proxy,
            backup_schedule: machine.backup_schedule,
        };
    }
}
