/**
 * App\Support\Imports\Dokploy\DokployMove (app/Support/Imports/Dokploy/DokployMove.php): moves an
 * import's ready services onto its machine, next to Dokploy. It makes the projects, environments
 * and tags, then deploys each service as a ServerOS app with its env, but no domain, so Dokploy
 * keeps serving until the domains switch. Databases are made empty with Dokploy's credentials,
 * and apps are pointed at them; their data moves in a later step.
 *
 * Each step is an ImportItem, so a second run skips what's done and tries again what failed. A
 * service that can't move fails on its own, and the rest go on.
 *
 * Symfony's Yaml is js-yaml here, on the core schema so dates stay strings, as Symfony leaves them.
 */
import { createHash } from 'node:crypto';
import yaml from 'js-yaml';
import { sql } from 'kysely';
import { transaction } from '@/server/db';
import { now } from '@/server/laravel/clock';
import { __ } from '@/server/laravel/translator';
import { ValidationException, Validator } from '@/server/laravel/validation';
import { ToolError } from '@/server/mcp/ToolError';
import { RefResolver } from '@/server/mcp/tools/Deploy/RefResolver';
import { Activity } from '@/server/models/Activity';
import { ContainerRegistry } from '@/server/models/ContainerRegistry';
import type { DaemonJob } from '@/server/models/DaemonJob';
import { Import } from '@/server/models/Import';
import { ImportItem } from '@/server/models/ImportItem';
import type { Machine } from '@/server/models/Machine';
import type { Project } from '@/server/models/Project';
import type { ProjectEnvironment } from '@/server/models/ProjectEnvironment';
import type { ProjectNode } from '@/server/models/ProjectNode';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { DaemonFacts } from '@/server/support/DaemonFacts';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { AppDeploys } from '@/server/support/Deploys/AppDeploys';
import { DeployRequest } from '@/server/support/Deploys/DeployRequest';
import { EnvFile } from '@/server/support/Deploys/EnvFile';
import { HostControl } from '@/server/support/Deploys/HostControl';
import { ImageReference } from '@/server/support/Images/ImageReference';
import { Imports } from '@/server/support/Imports/Imports';
import { Platform } from '@/server/support/Imports/Platform';
import { mbSubstr } from '@/server/support/Integrations/php';
import { Placement } from '@/server/support/Projects/Placement';
import { ProjectActions } from '@/server/support/Projects/ProjectActions';
import { ProjectNetwork } from '@/server/support/Projects/ProjectNetwork';
import { ServiceTemplateCatalog } from '@/server/support/ServiceTemplates/ServiceTemplateCatalog';
import { TemplateDeployment } from '@/server/support/ServiceTemplates/TemplateDeployment';
import { Tags } from '@/server/support/Tags/Tags';
import { DokployPreview, type PreviewRow } from './DokployPreview';
import type { Snapshot, SnapshotEnvironment, SnapshotProject, SnapshotService } from './DokploySnapshot';

type Bag = Record<string, unknown>;

interface Where {
    host: string;
    port: number;
    default: number;
}

const isRecord = (v: unknown): v is Bag => typeof v === 'object' && v !== null && !Array.isArray(v);

/** `$job?->command['job'][$key] ?? null` */
function commandJob(job: DaemonJob | null | undefined, key: string): unknown {
    const spec = job?.command?.job;

    return isRecord(spec) ? (spec[key] ?? null) : null;
}

const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);

/** preg_quote() */
const quote = (s: string): string => s.replace(/[.\\+*?[^\]$(){}=!<>|:\-#/]/g, '\\$&');

/** PHP's trim($s, $chars) for a handful of plain characters. */
function trimChars(value: string, chars: string): string {
    let start = 0;
    let end = value.length;
    while (start < end && chars.includes(value[start])) start++;
    while (end > start && chars.includes(value[end - 1])) end--;

    return value.slice(start, end);
}

/** Symfony's Yaml::parse: throws on a file it can't read. */
export function parseYaml(file: string): unknown {
    return yaml.load(file, { schema: yaml.CORE_SCHEMA });
}

/** Yaml::dump($value, $levels, 2): blocks that many levels deep, then inline. */
export function dumpYaml(value: unknown, levels = 8): string {
    return yaml.dump(value, { indent: 2, flowLevel: levels, lineWidth: -1, noRefs: true, schema: yaml.CORE_SCHEMA });
}

/** The first message of a ValidationException, as collect($e->errors())->flatten()->first() ?? $e->getMessage(). */
function firstError(e: ValidationException): string {
    return Object.values(e.errors).flat()[0] ?? e.message;
}

export class DokployMove {
    static readonly phpClass = 'App\\Support\\Imports\\Dokploy\\DokployMove';

    /**
     * The databases an import moves, as ServerOS's templates, the node kind they make, and the
     * image the template runs (on Docker Hub, unless it says which registries hand it out).
     */
    static readonly DATABASES: Record<string, { template: string; kind: string; image: string; registries?: string[] }> = {
        postgres: { template: 'postgres', kind: 'database', image: 'library/postgres' },
        mysql: { template: 'mysql', kind: 'database', image: 'library/mysql' },
        mariadb: { template: 'mariadb', kind: 'database', image: 'library/mariadb' },
        mongo: { template: 'mongodb', kind: 'database', image: 'library/mongo' },
        redis: { template: 'redis', kind: 'cache', image: 'library/redis' },
        valkey: { template: 'valkey', kind: 'cache', image: 'valkey/valkey' },
        keydb: { template: 'keydb', kind: 'cache', image: 'eqalpha/keydb' },
        // Dragonfly's own registry hands out the image GitHub's does, which the template runs.
        dragonfly: { template: 'dragonfly', kind: 'cache', image: 'dragonflydb/dragonfly', registries: ['ghcr.io', 'docker.dragonflydb.io'] },
        clickhouse: { template: 'clickhouse', kind: 'database', image: 'clickhouse/clickhouse-server' },
    };

    /** Builders that become Railpack here; Dockerfile stays itself. */
    private static readonly RAILPACK = ['nixpacks', 'heroku_buildpacks', 'paketo_buildpacks', 'static', 'railpack'];

    /** the name of the platform the import was read from, in what it says */
    private platform = 'Dokploy';

    /** a database's Dokploy appName => where apps reach it here, moved or moving in this run */
    private moved: Record<string, Where> = {};

    /** a database moving in this run, by key => the port it takes */
    private planned: Record<string, number> = {};

    /** ports Dokploy's services publish on the machine, which its running copies still hold */
    private dokployPorts: number[] = [];

    /** ports a database here doesn't take: Dokploy's, and whatever else the machine says listens */
    private busyPorts: number[] = [];

    constructor(
        private readonly projects: ProjectActions = ProjectActions.make(),
        private readonly network: ProjectNetwork = ProjectNetwork.make(),
        private readonly queue: DaemonJobQueue = DaemonJobQueue.make(),
        private readonly catalog: ServiceTemplateCatalog = ServiceTemplateCatalog.make(),
        private readonly refs: RefResolver = RefResolver.make(),
    ) {}

    static make(): DokployMove {
        return new DokployMove();
    }

    static isDatabase(kind: string): boolean {
        return Object.prototype.hasOwnProperty.call(DokployMove.DATABASES, kind);
    }

    /**
     * Moves every service the preview calls ready and that isn't moving or moved already, until
     * `until` (a microtime, in seconds) if it's given: then it stops between services and says
     * there's more, for the next run to go on. Compose apps move only when `compose` says whoever
     * asked may run what a Compose file can (the page, or an MCP key allowed to run commands).
     */
    async run(record: Import, user: User, until: number | null = null, compose = false): Promise<{ started: number; more: boolean }> {
        const machine = await record.related<Machine | null>('machine');
        const snapshot = record.snapshot as Snapshot | null;
        if (machine === null || snapshot === null || record.status !== Import.READY) {
            throw new RuntimeException('That import isn’t ready to move.');
        }
        DokployMove.assertOwnMachine(record, machine);
        // Before anything is made: a machine that can't take work would leave projects with every service failed.
        const reason = await this.queue.unavailable(machine);
        if (reason !== null) {
            throw new RuntimeException(reason);
        }

        const workspace = await record.related<Workspace>('workspace');
        this.platform = Platform.name(record.platform);
        const preview = await new DokployPreview(snapshot, workspace, machine, await Imports.own(record), await Imports.pinned(record), this.platform).build();
        const rows = new Map<string, PreviewRow>(preview.rows.map((row) => [row.key, row]));
        const items = new Map<string, ImportItem>(((await record.items().with('job').get()) as ImportItem[]).map((item) => [item.key, item]));
        this.ports(snapshot, machine);
        // Where every database is, or will be, before any app's settings are made: an app can use a database in a
        // project read after its own.
        await this.plan(snapshot, machine, rows, items);
        let started = 0;
        let more = false;
        const touched = new Map<number, Project>();

        const services: [SnapshotProject, Project, SnapshotEnvironment, SnapshotService][] = [];
        for (const source of snapshot.projects) {
            const project = await this.project(record, workspace, user, source, items);
            touched.set(project.id, project);
            for (const environment of source.environments) {
                await this.environment(record, project, environment, items);
                for (const service of environment.services) {
                    services.push([source, project, environment, service]);
                }
            }
        }
        // Every project's databases first, so an app never goes out before the database it's pointed at.
        services.sort((a, b) => Number(!DokployMove.isDatabase(a[3].kind)) - Number(!DokployMove.isDatabase(b[3].kind)));

        for (const [source, project, environment, service] of services) {
            const key = `${service.kind}:${service.id}`;
            const row = rows.get(key) ?? null;
            let item = items.get(key) ?? null;
            if (row === null || row.state !== DokployPreview.READY || (item !== null && [ImportItem.DEPLOYING, ImportItem.DONE].includes(item.state))) {
                continue;
            }
            if (service.kind === 'compose' && !compose) {
                items.set(
                    key,
                    await ImportItem.query().updateOrCreate(
                        { import_id: record.id, key },
                        {
                            project_id: project.id,
                            service: row.target,
                            state: ImportItem.FAILED,
                            error: __('Moving a Compose app takes a connection allowed to run commands. Move it from the import page.'),
                        },
                    ),
                );

                continue;
            }
            if (until !== null && Date.now() / 1000 >= until) {
                more = true;
                break;
            }
            const before = item === null ? null : commandJob(await item.related<DaemonJob | null>('job'), 'port');
            const target = await this.environment(record, project, environment, items);
            item = await ImportItem.query().updateOrCreate(
                { import_id: record.id, key },
                {
                    project_id: project.id,
                    environment_id: target.id,
                    service: row.target,
                    state: ImportItem.DEPLOYING,
                    error: null,
                    daemon_job_id: null,
                },
            );
            try {
                await this.deploy(record, workspace, user, machine, project, target, source, environment, service, item, this.planned[key] ?? null);
                started++;
                if (DokployMove.isDatabase(service.kind)) {
                    await this.movedAfter(snapshot, items, service, isInt(before) ? before : null);
                }
            } catch (e) {
                if (e instanceof ValidationException) {
                    await item.forceFill({ state: ImportItem.FAILED, error: firstError(e) }).save();
                } else if (e instanceof RuntimeException || e instanceof ToolError) {
                    await item.forceFill({ state: ImportItem.FAILED, error: e.message }).save();
                } else {
                    throw e;
                }
            }
            if (item.state === ImportItem.FAILED && DokployMove.isDatabase(service.kind)) {
                // Nothing went out, so the apps after it keep Dokploy's name for it, and say so once it moves.
                delete this.moved[service.appName];
            }
        }

        for (const project of touched.values()) {
            await this.network.sync(project, user);
        }
        await record.forceFill({ moved_at: now() }).save();

        return { started, more };
    }

    /**
     * The machine is still the workspace's: one moved to another workspace since it was chosen
     * isn't deployed onto.
     *
     * @throws RuntimeException
     */
    static assertOwnMachine(record: Import, machine: Machine): void {
        if (machine.workspace_id !== record.workspace_id) {
            throw new RuntimeException(__(':machine isn’t in this workspace any more. Choose another machine to move it to.', { machine: machine.name }));
        }
    }

    /** The ServerOS project for a Dokploy project: made the first time, with its tags, and found again by its item after that. */
    private async project(record: Import, workspace: Workspace, user: User, source: SnapshotProject, items: Map<string, ImportItem>): Promise<Project> {
        const key = `project:${source.id}`;
        const found = items.get(key);
        const existing = found === undefined ? null : await found.related<Project | null>('project');
        if (existing !== null) {
            return existing;
        }

        const name = mbSubstr(String(source.name), 0, 80);
        const taken = ((await workspace.projects().pluck('name')) as string[]).map((n) => n.toLowerCase());
        let attempt = name;
        for (let n = 2; taken.includes(attempt.toLowerCase()); n++) {
            attempt = `${name} ${n}`;
        }
        let project: Project;
        try {
            project = await this.projects.create(workspace, user, attempt);
        } catch (e) {
            if (!(e instanceof ValidationException)) throw e;
            throw new RuntimeException(__('ServerOS couldn’t make the project :name: :why', { name: attempt, why: firstError(e) }));
        }
        // Kept straight away, so a run after one that stopped here finds it, rather than making "Name 2".
        items.set(key, await ImportItem.query().updateOrCreate({ import_id: record.id, key }, { project_id: project.id, state: ImportItem.DONE }));
        if (source.tags.length > 0) {
            try {
                await transaction(async () => {
                    const tags = await Tags.resolve(
                        workspace,
                        source.tags.map((tag) => tag.name),
                        true,
                    );
                    await Tags.change(workspace, 'project', [project.id], null, tags);
                });
            } catch (e) {
                // A tag ServerOS won't take (a name too long, say) leaves the project untagged, not unmoved.
                if (!(e instanceof ValidationException)) throw e;
            }
        }

        return project;
    }

    /** The project's environment for a Dokploy one: production is the one the project starts with, and the others are made next to it. */
    private async environment(record: Import, project: Project, source: SnapshotEnvironment, items: Map<string, ImportItem>): Promise<ProjectEnvironment> {
        const key = `environment:${source.id}`;
        const id = items.get(key)?.environment_id ?? null;
        if (id !== null) {
            const found = (await project.environments().find(id)) as ProjectEnvironment | null;
            if (found !== null) return found;
        }

        const production = await project.production();
        // As long as an environment's name can be (project_environments.name).
        const name = mbSubstr(String(source.name), 0, 40);
        let environment: ProjectEnvironment;
        if (name.toLowerCase() === 'production') {
            environment = production;
        } else {
            environment =
                ((await project
                    .environments()
                    .whereRaw(sql`lower(name) = ${name.toLowerCase()}`)
                    .first()) as ProjectEnvironment | null) ??
                ((await project.environments().create({
                    name,
                    position: Math.trunc(Number((await project.environments().max('position')) ?? 0)) + 1,
                    source_id: production.id,
                })) as ProjectEnvironment);
        }
        items.set(key, await ImportItem.query().updateOrCreate({ import_id: record.id, key }, { project_id: project.id, environment_id: environment.id, state: ImportItem.DONE }));

        return environment;
    }

    /**
     * Queues one service's deploy and puts it on its project.
     *
     * @param port the port a database had before, when it's tried again
     */
    private async deploy(
        record: Import,
        workspace: Workspace,
        user: User,
        machine: Machine,
        target: Project,
        place: ProjectEnvironment,
        source: SnapshotProject,
        environment: SnapshotEnvironment,
        service: SnapshotService,
        item: ImportItem,
        port: number | null = null,
    ): Promise<void> {
        const name = String(item.service ?? '');
        const env = this.env(source, environment, service);
        await DeployRequest.assertDocker(machine, user);

        const database = DokployMove.DATABASES[service.kind] ?? null;
        let template = null;
        if (database !== null) {
            template = this.catalog.find(database.template);
            if (template === null) throw new RuntimeException(`ServerOS has no ${database.template} template.`);
        }
        // On its project before its deploy goes out: if that can't be saved, nothing is deploying without it.
        const created = (await target.nodes().create({
            machine_id: machine.id,
            environment_id: place.id,
            name,
            kind: database?.kind ?? 'app',
            template: template?.slug ?? null,
        })) as ProjectNode;
        await item.forceFill({ project_node_id: created.id }).save();
        let job: DaemonJob;
        try {
            if (template !== null) {
                // Its own port from a deploy that failed and was taken off is still its to use.
                port ??= await Placement.freePort(machine, template.port, this.busyPorts);
                // On Dokploy's version of it, so its data loads; the preview waits on an image that isn't the official one.
                const deployment = await TemplateDeployment.make(template, machine, {
                    service: name,
                    port,
                    env: DokployMove.credentials(service),
                    tag: DokployMove.officialTag(service),
                });
                job = await this.queue.deploy(machine, user, deployment.job(), { trigger: Imports.trigger(record) });
                this.remember(machine, service, port, template.port);
            } else if (service.kind === 'compose') {
                job = await this.queue.deploy(machine, user, this.composeJob(name, service, env), { trigger: Imports.trigger(record) });
            } else {
                const [sent, branch] = await this.appJob(record, workspace, user, machine, name, service, env);
                job = sent;
                if (branch !== null) {
                    await AppDeploys.rememberBranch(machine, name, branch);
                }
            }
        } catch (e) {
            // Nothing went out, so it comes off its project again.
            await created.delete();
            await item.forceFill({ project_node_id: null }).save();

            throw e;
        }
        await item.forceFill({ daemon_job_id: job.id }).save();
        await Activity.record(workspace, 'import.service', service.name, machine, user, { as: name, project: target.name, platform: record.platform });
    }

    /**
     * An app from an image or a repository, through the templates the deploy dialog uses, with
     * the build Dokploy had (Railpack for what it built with Nixpacks or buildpacks).
     */
    private async appJob(
        record: Import,
        workspace: Workspace,
        user: User,
        machine: Machine,
        name: string,
        service: SnapshotService,
        env: Record<string, string>,
    ): Promise<[DaemonJob, string | null]> {
        void record;
        const port = service.domains[0]?.port ?? service.port ?? service.ports[0]?.target ?? null;
        const repo = service.source === 'github' ? (service.repo === null ? null : `https://github.com/${service.repo}.git`) : service.source === 'git' ? service.repo : null;
        const image = service.source === 'docker' || service.source === null || service.kind === 'libsql' ? service.image : null;

        let template;
        let build: Bag;
        if (image !== null) {
            template = this.catalog.find('docker-image');
            if (template === null) throw new RuntimeException('ServerOS has no docker-image template.');
            build = { image, volumes: DokployMove.volumes(service) };
        } else if (repo !== null && repo.startsWith('https://')) {
            const dockerfile = service.build === 'dockerfile' || (service.build !== null && !DokployMove.RAILPACK.includes(service.build));
            template = this.catalog.find(dockerfile ? 'custom-dockerfile' : 'auto-build');
            if (template === null) throw new RuntimeException('ServerOS has no template to build it.');
            build = Object.fromEntries(
                Object.entries({
                    dockerfile: dockerfile && service.dockerfile !== null && service.dockerfile !== 'Dockerfile' ? service.dockerfile : null,
                    volumes: DokployMove.volumes(service),
                }).filter(([, v]) => v !== null && !(Array.isArray(v) && v.length === 0)),
            );
        } else {
            throw new RuntimeException(
                service.source === 'gitlab'
                    ? __('Apps from GitLab move in a later step.')
                    : service.source === 'drop'
                      ? __('Upload its code again to move it.')
                      : __('Only https git addresses can be moved for now.'),
            );
        }
        DeployRequest.assertTemplateSupported(machine, template);

        const empty = (v: unknown): boolean => v === null || v === '' || (Array.isArray(v) && v.length === 0) || (isRecord(v) && Object.keys(v).length === 0);
        const data: Bag = Object.fromEntries(
            Object.entries({
                service: name,
                port: isInt(port) ? port : null,
                repo: template.isApp() ? repo : null,
                base_dir: template.isApp() && service.path !== null && trimChars(service.path, '/') !== '' ? trimChars(service.path, '/') : null,
                extra_env: DokployMove.dotenv(env),
                build,
            }).filter(([, v]) => !empty(v)),
        );

        let branch: string | null = null;
        if (template.isApp()) {
            DeployRequest.assertPublicRepo(String(repo));
            const resolved = await this.refs.resolve(String(repo), service.branch, workspace);
            data.commit = resolved.commit;
            branch = resolved.ref;
        }
        const validated = await Validator.make(data, DeployRequest.templateRules(template) as never, DeployRequest.templateMessages()).validate();
        const deployment = await TemplateDeployment.make(template, machine, validated);
        await deployment.check();

        return [await this.queue.deploy(machine, user, deployment.job(), { trigger: Imports.trigger(record) }), branch];
    }

    /**
     * A Compose app from the file Dokploy kept, without what Dokploy added to it: its Traefik
     * labels, its network, and a stack's deploy settings.
     */
    private composeJob(name: string, service: SnapshotService, env: Record<string, string>): Bag {
        if (service.composeFile === null) {
            throw new RuntimeException(__('Its Compose file is in a repository. Deploy that repository’s Compose file from ServerOS for now.'));
        }
        let compose: unknown;
        try {
            compose = parseYaml(service.composeFile);
        } catch {
            throw new RuntimeException(__('ServerOS couldn’t read its Compose file.'));
        }
        if (!isRecord(compose) || !(isRecord(compose.services) || Array.isArray(compose.services))) {
            throw new RuntimeException(__('ServerOS couldn’t read its Compose file.'));
        }
        // Its preview waits on these too: two copies on one data directory corrupt it, and a folder emptied on every
        // deploy, or another app's, loses or mixes its files.
        const waits = DokployPreview.composeWaits(DokployPreview.composeData(service.composeFile, name), this.platform);
        if (waits.length > 0) {
            throw new RuntimeException(waits[0]);
        }
        const original = JSON.stringify(compose);
        const servicesOf = compose.services as Bag | unknown[];
        for (const [key, value] of Object.entries(servicesOf)) {
            if (!isRecord(value)) continue;
            const definition: Bag = { ...value };
            delete definition.deploy;
            const labels = definition.labels;
            if (Array.isArray(labels)) {
                const kept = labels.filter((label) => !String(label).startsWith('traefik.'));
                if (kept.length === 0) delete definition.labels;
                else definition.labels = kept;
            } else if (isRecord(labels)) {
                const kept = Object.fromEntries(Object.entries(labels).filter(([label]) => !label.startsWith('traefik.')));
                if (Object.keys(kept).length === 0) delete definition.labels;
                else definition.labels = kept;
            }
            const networks = definition.networks;
            if (Array.isArray(networks)) {
                const kept = networks.filter((n) => n !== 'dokploy-network');
                if (kept.length === 0) delete definition.networks;
                else definition.networks = kept;
            } else if (isRecord(networks)) {
                const kept = Object.fromEntries(Object.entries(networks).filter(([n]) => n !== 'dokploy-network'));
                if (Object.keys(kept).length === 0) delete definition.networks;
                else definition.networks = kept;
            }
            (servicesOf as Record<string, unknown>)[key] = definition;
        }
        if (isRecord(compose.networks)) {
            delete compose.networks['dokploy-network'];
            if (Object.keys(compose.networks).length === 0) delete compose.networks;
        }
        // Written again only when something came out: a round trip can change dates and empty lists.
        const file = JSON.stringify(compose) === original ? service.composeFile : dumpYaml(compose);
        // Refused for everyone, not only connections without "Run commands": a file read from Dokploy is checked by a person first.
        if (HostControl.inFiles([file])) {
            throw new RuntimeException(__('Its Compose file can control the machine (the Docker socket or privileged), so deploy it yourself after checking it.'));
        }

        return {
            type: 'deploy',
            service: name,
            repo: '',
            commit: createHash('sha1').update(`dokploy-compose\n${file}`).digest('hex'),
            files: { 'compose.yaml': file },
            compose_file: 'compose.yaml',
            dockerfile: null,
            env,
            health: null,
            domains: [],
            port: null,
        };
    }

    /**
     * A service's env as Dokploy gives it to the service: its own, with `${{project.X}}` and
     * `${{environment.X}}` filled in, and every database moving or moved pointed at where it is here.
     */
    private env(project: SnapshotProject, environment: SnapshotEnvironment, service: SnapshotService): Record<string, string> {
        const raw = DokployMove.resolved(project, environment, service);
        const env: Record<string, string> = {};
        for (const [key, original] of Object.entries(raw)) {
            let value = original;
            for (const [from, to] of Object.entries(this.moved)) {
                value = DokployMove.pointAt(value, from, to);
            }
            env[key] = value;
        }
        // A host on its own (DB_HOST=shop-db) with its port beside it (DB_PORT=5432): the port goes with it.
        for (const [key, value] of Object.entries(raw)) {
            const to = Object.prototype.hasOwnProperty.call(this.moved, value) ? this.moved[value] : null;
            const m = /^(.*)HOST$/i.exec(key);
            if (to === null || m === null) continue;
            for (const portKey of [`${m[1]}PORT`, `${m[1]}port`]) {
                if ((raw[portKey] ?? null) === String(to.default)) {
                    env[portKey] = String(to.port);
                }
            }
        }

        return env;
    }

    /** A service's own env, with `${{project.X}}` and `${{environment.X}}` filled in from its project's and environment's. */
    static resolved(project: SnapshotProject, environment: SnapshotEnvironment, service: SnapshotService): Record<string, string> {
        const shared: Record<string, Record<string, string>> = {
            project: EnvFile.parse(String(project.env ?? '')).variables,
            environment: EnvFile.parse(String(environment.env ?? '')).variables,
        };
        const raw: Record<string, string> = {};
        for (const [key, value] of Object.entries(EnvFile.parse(service.env).variables)) {
            raw[key] = String(value).replace(/\$\{\{\s*(project|environment)\.([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g, (_m, scope: string, name: string) => String(shared[scope]?.[name] ?? ''));
        }

        return raw;
    }

    /**
     * A value with a database's Dokploy hostname pointed at where it is here: the host alone, or
     * host and port, wherever it's a host. Not a URL's scheme (postgres://) or its user
     * (postgres:secret@), which can share the name of an app called "postgres".
     */
    private static pointAt(value: string, from: string, to: Where): string {
        const withPort = new RegExp(`(?<![A-Za-z0-9_.-])${quote(from)}:${to.default}(?![0-9])(?![^@\\s\\/?#]*@)`, 'g');
        value = value.replace(withPort, () => `${to.host}:${to.port}`);

        return value.replace(DokployMove.host(from, 'g'), () => to.host);
    }

    /**
     * The ports a database here stays off: those Dokploy's services publish (a Postgres on 5432,
     * say), which its running copies hold, and whatever the machine last said is listening.
     */
    private ports(snapshot: Snapshot, machine: Machine): void {
        const dokploy: number[] = [];
        for (const project of snapshot.projects) {
            for (const environment of project.environments) {
                for (const service of environment.services) {
                    dokploy.push(...service.ports.map((p) => p.published));
                    if (service.externalPort !== null) {
                        dokploy.push(service.externalPort);
                    }
                }
            }
        }
        const listening: number[] = [];
        const listeners = machine.inventory?.listeners;
        for (const listener of Array.isArray(listeners) ? listeners : isRecord(listeners) ? Object.values(listeners) : []) {
            const port = isRecord(listener) ? listener.port : undefined;
            if (typeof port === 'number' || (typeof port === 'string' && port.trim() !== '' && !Number.isNaN(Number(port)))) {
                listening.push(Math.trunc(Number(port)));
            }
        }
        this.dokployPorts = [...new Set(dokploy)];
        this.busyPorts = [...new Set([...dokploy, ...listening])];
    }

    /** Whether a deploy failed because its port was taken. */
    private static portFailed(job: DaemonJob): boolean {
        if (!['failed', 'timed_out', 'refused'].includes(job.state)) {
            return false;
        }
        const error = isRecord(job.error) ? job.error : {};
        const asList = (v: unknown): unknown[] => (v === null || v === undefined ? [] : Array.isArray(v) ? v : isRecord(v) ? Object.values(v) : [v]);
        const text = [error.message ?? null, ...asList(error.output_tail), ...asList(job.log)].filter((v): v is string => typeof v === 'string').join('\n');

        return /port is already allocated|address already in use|EADDRINUSE|failed to bind host port/i.test(text);
    }

    /**
     * Where each database apps can be pointed at is, before any app moves: one moving or moved
     * already, where it went, and one this run moves, the port it will take.
     */
    private async plan(snapshot: Snapshot, machine: Machine, rows: Map<string, PreviewRow>, items: Map<string, ImportItem>): Promise<void> {
        this.moved = {};
        this.planned = {};
        for (const project of snapshot.projects) {
            for (const environment of project.environments) {
                for (const service of environment.services) {
                    const key = `${service.kind}:${service.id}`;
                    const row = rows.get(key) ?? null;
                    const item = items.get(key) ?? null;
                    const template = DokployMove.isDatabase(service.kind) ? this.catalog.find(DokployMove.DATABASES[service.kind].template) : null;
                    if (row === null || template === null) {
                        continue;
                    }
                    if (item !== null && item.state !== ImportItem.FAILED && item.service !== null) {
                        const port = commandJob(await Placement.latestDeploy(machine, item.service), 'port');
                        this.remember(machine, service, isInt(port) ? port : template.port, template.port);

                        continue;
                    }
                    if (row.state !== DokployPreview.READY) {
                        continue;
                    }
                    // Tried again, it keeps the port the apps moved with it were given, unless that port was the trouble.
                    const job = item === null ? null : await item.related<DaemonJob | null>('job');
                    const before = commandJob(job, 'port');
                    const kept = isInt(before) && job !== null && !DokployMove.portFailed(job) && !this.dokployPorts.includes(before) ? before : null;
                    const port = kept ?? (await Placement.freePort(machine, template.port, [...this.busyPorts, ...Object.values(this.planned)]));
                    this.planned[key] = port;
                    this.remember(machine, service, port, template.port);
                }
            }
        }
    }

    /**
     * A database that moved after apps that use it: an app moved before it still has Dokploy's
     * name for it, and one moved with it on another port still has that port, so each says what to
     * change.
     *
     * @param from the port it had when it last went out
     */
    private async movedAfter(snapshot: Snapshot, items: Map<string, ImportItem>, database: SnapshotService, from: number | null): Promise<void> {
        const to = this.moved[database.appName] ?? null;
        if (to === null) {
            return;
        }
        const name = String(items.get(`${database.kind}:${database.id}`)?.service ?? database.name);
        for (const project of snapshot.projects) {
            for (const environment of project.environments) {
                for (const service of environment.services) {
                    const item = items.get(`${service.kind}:${service.id}`) ?? null;
                    if (
                        DokployMove.isDatabase(service.kind) ||
                        item === null ||
                        ![ImportItem.DEPLOYING, ImportItem.DONE].includes(item.state) ||
                        !DokployMove.uses(project, environment, service, database.appName)
                    ) {
                        continue;
                    }
                    const sent = commandJob(await item.related<DaemonJob | null>('job'), 'env');
                    let error: string;
                    const sentValues = Array.isArray(sent) ? sent : isRecord(sent) ? Object.values(sent) : null;
                    if (sentValues === null || DokployMove.names(sentValues.map((v) => String(v)).join('\n'), database.appName)) {
                        error = __(':database moved after this app, so its env still names :platform’s :old. Point it at :address and deploy the app again.', {
                            database: name,
                            old: database.appName,
                            address: `${to.host}:${to.port}`,
                            platform: this.platform,
                        });
                    } else if (from !== null && from !== to.port) {
                        error = __(':database is on port :port now, after this app moved with :old in its env. Change it there and deploy the app again.', {
                            database: name,
                            port: String(to.port),
                            old: String(from),
                        });
                    } else {
                        continue;
                    }
                    await item.forceFill({ error }).save();
                }
            }
        }
    }

    /**
     * Whether a service uses a database, by the rule that points it there: its env names the
     * database's Dokploy hostname as a host, whichever project either is in. Moving points every
     * such app at the database's ServerOS copy.
     *
     * @param project the service's Dokploy project
     * @param environment the service's Dokploy environment
     */
    static uses(project: SnapshotProject, environment: SnapshotEnvironment, service: SnapshotService, appName: string): boolean {
        return DokployMove.names(Object.values(DokployMove.resolved(project, environment, service)).join('\n'), appName);
    }

    /** Whether `text` names a database's Dokploy hostname as a host. */
    private static names(text: string, host: string): boolean {
        return DokployMove.host(host).test(text);
    }

    /** A Dokploy hostname where it's a host: not inside a longer name, a URL's scheme (postgres://), or its user (postgres:secret@). */
    private static host(name: string, flags = ''): RegExp {
        return new RegExp(`(?<![A-Za-z0-9_.-])${quote(name)}(?![A-Za-z0-9_.-])(?!:\\/\\/)(?![^@\\s\\/?#]*@)`, flags);
    }

    /**
     * The tag of a database's Dokploy image when it's its engine's official image (postgres:16,
     * mysql:8.0, docker.io/library/mariadb:10.11), which ServerOS's template runs; null when it's
     * another image, or Dokploy didn't say.
     */
    static officialTag(service: Pick<SnapshotService, 'kind' | 'image'>): string | null {
        const database = DokployMove.isDatabase(service.kind) ? DokployMove.DATABASES[service.kind] : null;
        const image = service.image === null ? null : ImageReference.parse(service.image);

        return database !== null && image !== null && image.repository === database.image && (database.registries ?? [ContainerRegistry.DOCKER_HUB]).includes(image.registry)
            ? image.tag
            : null;
    }

    /** Notes where a database is, for the apps pointed at it. */
    private remember(machine: Machine, service: SnapshotService, port: number, fallback: number): void {
        this.moved[service.appName] = { host: DaemonFacts.dockerBridge(machine.facts ?? {}), port, default: fallback };
    }

    /** Dokploy's database credentials as the template's fields, so apps and the data that moves later still match them. */
    private static credentials(service: SnapshotService): Record<string, string> {
        const d = (service.database ?? {}) as Record<string, string | undefined>;
        const fields: Record<string, Record<string, string | undefined>> = {
            postgres: { POSTGRES_USER: d.user, POSTGRES_PASSWORD: d.password, POSTGRES_DB: d.name },
            mysql: { MYSQL_DATABASE: d.name, MYSQL_USER: d.user, MYSQL_PASSWORD: d.password, MYSQL_ROOT_PASSWORD: d.rootPassword },
            mariadb: { MARIADB_DATABASE: d.name, MARIADB_USER: d.user, MARIADB_PASSWORD: d.password, MARIADB_ROOT_PASSWORD: d.rootPassword },
            mongo: { MONGO_USER: d.user, MONGO_PASSWORD: d.password },
            redis: { REDIS_PASSWORD: d.password },
            valkey: { VALKEY_PASSWORD: d.password },
            keydb: { KEYDB_PASSWORD: d.password },
            dragonfly: { DRAGONFLY_PASSWORD: d.password },
            clickhouse: { CLICKHOUSE_DB: d.name, CLICKHOUSE_USER: d.user, CLICKHOUSE_PASSWORD: d.password },
        };

        return Object.fromEntries(Object.entries(fields[service.kind] ?? {}).filter((entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1] !== ''));
    }

    /** Dokploy's named volumes, as the app's own. Bind and file mounts wait for the daemon to support them. */
    private static volumes(service: SnapshotService): { name: string; path: string }[] {
        return service.mounts.filter((mount) => mount.type === 'volume').map((mount) => ({ name: DokployMove.volumeName(mount.mountPath), path: mount.mountPath }));
    }

    /**
     * A volume's name, from its whole path in the container (/app/cache is app-cache, beside
     * /var/cache's var-cache): two mounts of one service never share a path, so they never share a
     * name, and moving it again lands on the same volume whatever else changed in Dokploy. A path
     * its name wouldn't read back to (capitals, dashes, too long) gets a few characters of its hash
     * too.
     */
    static volumeName(mountPath: string): string {
        const path = trimChars(mountPath, '/');
        const name = path.replaceAll('/', '-');
        if (Buffer.byteLength(name) <= 63 && /^[a-z0-9][a-z0-9_.]*(\/[a-z0-9_.]+)*$/.test(path)) {
            return name;
        }
        const slug = trimChars(trimChars(path.toLowerCase().replace(/[^a-z0-9_.]+/g, '-'), '-._').slice(0, 56), '-._');

        return (slug === '' ? '' : `${slug}-`) + createHash('sha1').update(path).digest('hex').slice(0, 6);
    }

    private static dotenv(env: Record<string, string>): string | null {
        const entries = Object.entries(env);
        if (entries.length === 0) {
            return null;
        }

        return entries.map(([key, value]) => EnvFile.line(key, value)).join('\n');
    }
}
