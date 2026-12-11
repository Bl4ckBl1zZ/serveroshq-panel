/**
 * App\Support\Projects\Environments (app/Support/Projects/Environments.php): a project's
 * environments. A new one copies another's apps (without their domains, and without the
 * settings that reach the original's services) and gets fresh databases from the same
 * templates; removing one takes its containers off the machines (once they can be reached),
 * and promoting deploys one environment's code to the environment it was copied from.
 */
import { now } from '@/server/laravel/clock';
import { app } from '@/server/laravel/container';
import { report } from '@/server/log';
import { Activity } from '@/server/models/Activity';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { Project } from '@/server/models/Project';
import type { ProjectEnvironment } from '@/server/models/ProjectEnvironment';
import { ProjectLink } from '@/server/models/ProjectLink';
import { ProjectNode } from '@/server/models/ProjectNode';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Deploys } from '@/server/mcp/tools/Deploy/Deploys';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { HostControl } from '@/server/support/Deploys/HostControl';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { mbSubstr } from '@/server/support/Integrations/php';
import { ServiceTemplateCatalog } from '@/server/support/ServiceTemplates/ServiceTemplateCatalog';
import { TemplateDeployment } from '@/server/support/ServiceTemplates/TemplateDeployment';
import { Connections } from './Connections';
import { jobSpec } from './ProjectLinks';
import { ProjectNetwork } from './ProjectNetwork';
import { Placement } from './Placement';

type Spec = Record<string, unknown>;
export type AdjustApp = (spec: Spec, original: ProjectNode) => Spec | Promise<Spec>;

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const blank = (value: unknown): boolean => value === null || value === undefined || (typeof value === 'string' && value.trim() === '') || (Array.isArray(value) && value.length === 0);

function asStrings(value: unknown): Record<string, string> {
    const out: Record<string, string> = {};
    if (isRecord(value) || Array.isArray(value)) {
        for (const [key, v] of Object.entries(value)) out[key] = v === null || v === undefined || v === false ? '' : v === true ? '1' : String(v);
    }
    return out;
}

function keysOf(value: unknown): string[] {
    return isRecord(value) || Array.isArray(value) ? Object.keys(value) : [];
}

/** ProjectLink::pluck('env')->flatten()->filter(): the setting names an app's connections wrote. */
async function managedNames(appNode: ProjectNode): Promise<string[]> {
    const lists = await ProjectLink.query().where('app_node_id', appNode.id).pluck<unknown>('env');
    const names: string[] = [];
    const walk = (value: unknown) => {
        if (Array.isArray(value)) value.forEach(walk);
        else if (isRecord(value)) Object.values(value).forEach(walk);
        else if (value !== null && value !== undefined && value !== '' && value !== false && value !== 0 && value !== '0') names.push(String(value));
    };
    lists.forEach(walk);

    return names;
}

export class Environments {
    static readonly KEY = 'App\\Support\\Projects\\Environments';

    static readonly CONNECTION =
        /^(DATABASE_URL|DB_[A-Z0-9_]+|(POSTGRES|PG|MYSQL|MARIADB|MONGO|MONGODB)_?[A-Z0-9_]*|REDIS_[A-Z0-9_]+|VALKEY_[A-Z0-9_]+|CACHE_URL|QUEUE_URL|AWS_[A-Z0-9_]+|S3_[A-Z0-9_]+|PUSHER_[A-Z0-9_]+)$/;

    private readonly secretsByEnvironment = new Map<number, string[]>();

    static make(): Environments {
        return app.make<Environments>(Environments.KEY, () => new Environments());
    }

    private get queue(): DaemonJobQueue {
        return DaemonJobQueue.make();
    }

    private get catalog(): ServiceTemplateCatalog {
        return ServiceTemplateCatalog.make();
    }

    private get connections(): Connections {
        return Connections.make();
    }

    private get network(): ProjectNetwork {
        return ProjectNetwork.make();
    }

    async create(
        project: Project,
        source: ProjectEnvironment,
        name: string,
        machines: Map<number, Machine>,
        copyData: boolean,
        user: User,
        adjustApp: AdjustApp | null = null,
        attributes: Record<string, unknown> = {},
    ): Promise<[ProjectEnvironment, string[]]> {
        const position = Math.trunc(Number((await project.environments().max('position')) ?? 0)) + 1;
        // One insert, so a clash on (project_id, pull_request) leaves no row behind.
        const environment = (await project.environments().forceCreate({ name, position, source_id: source.id, ...attributes })) as ProjectEnvironment;
        const suffix = name.replace(/[^a-z0-9]+/gi, '-').toLowerCase();

        const copies = new Map<number, ProjectNode>();
        const skipped: string[] = [];
        const dropped: [string, string[]][] = [];
        const loaded = (await source.nodes().with('machine').get()) as ProjectNode[];
        // sortBy is stable: resources first, then apps.
        const nodes = [...loaded.filter((node) => !node.isApp()), ...loaded.filter((node) => node.isApp())];
        for (const node of nodes) {
            const nodeMachine = await node.related<Machine>('machine');
            const machine = machines.get(node.machine_id) ?? nodeMachine;
            if (nodeMachine.workspace_id !== project.workspace_id || machine.workspace_id !== project.workspace_id) {
                skipped.push(`${node.name}: its machine moved to another workspace.`);
                continue;
            }
            try {
                if (node.isApp()) {
                    const [copy, left] = await this.copyApp(environment, node, machine, suffix, user, adjustApp);
                    copies.set(node.id, copy);
                    if (left.length > 0) dropped.push([copy.name, left]);
                } else {
                    copies.set(node.id, await this.copyResource(environment, node, machine, suffix, copyData, user));
                }
            } catch (e) {
                if (!(e instanceof RuntimeException)) throw e;
                skipped.push(`${node.name}: ${e.message}`);
            }
        }

        if (nodes.length > 0) {
            for (const link of await ProjectLink.query()
                .whereIn(
                    'app_node_id',
                    nodes.map((node) => node.id),
                )
                .get()) {
                const appCopy = copies.get(link.app_node_id);
                const resourceCopy = copies.get(link.resource_node_id);
                if (appCopy !== undefined && resourceCopy !== undefined) {
                    await project.links().firstOrCreate({ app_node_id: appCopy.id, resource_node_id: resourceCopy.id });
                }
            }
        }

        await this.network.sync(project, user);

        for (const [appName, names] of dropped) {
            skipped.push(
                `${appName} was left without ${names.join(', ')}, which reach ${source.name}’s services. Its own connections fill in the usual ones; set any others in its Settings.`,
            );
        }

        return [environment, skipped];
    }

    async remove(environment: ProjectEnvironment, removeServices: boolean, user: User): Promise<void> {
        const project = await environment.related<Project>('project');
        // Its apps leave the project, and their copies on other machines go.
        const { AppNodes } = await import('@/server/support/Deploys/AppNodes');
        const appNodes = app.make<InstanceType<typeof AppNodes>>('App\\Support\\Deploys\\AppNodes', () => new AppNodes());
        for (const node of await environment.nodes().get()) {
            await (appNodes as unknown as { leftProject(node: ProjectNode, user: User): Promise<void> }).leftProject(node, user);
        }
        if (!removeServices) {
            await environment.delete();
            await this.network.sync(project, user);

            return;
        }

        await environment
            .forceFill({
                removing_at: now(),
                name: mbSubstr(`${environment.name} (removing ${environment.id})`, 0, 40),
                pull_request: null,
                refresh: null,
            })
            .save();
        await this.continueRemoving(environment, user);
    }

    async continueRemoving(environment: ProjectEnvironment, user: User): Promise<void> {
        const project = await environment.related<Project>('project');
        for (const node of await environment.nodes().get()) {
            if (await this.removeFromMachine(node, user)) {
                await node.delete();
            }
        }

        const left = await environment.nodes().with('machine').get();
        if (left.length > 0 && environment.removing_at?.gt(now().subDay())) return;
        if (left.length > 0) {
            const names: string[] = [];
            for (const node of left) names.push(`${node.name} on ${(await node.related<Machine>('machine')).name}`);
            await Activity.system(await project.related<Workspace>('workspace'), 'project.environment_leftovers', project.name, null, { names });
        }
        await environment.delete();
        await this.network.sync(project, user);
    }

    async plan(from: ProjectEnvironment, to: ProjectEnvironment): Promise<Record<string, unknown>[]> {
        const rows: Record<string, unknown>[] = [];
        for (const [copy, target] of await this.pairs(from, to)) {
            const source = await Deploys.lastDeploy(await copy.related<Machine>('machine'), copy.name);
            const targetMachine = await target.related<Machine>('machine');
            const live = await Deploys.lastDeploy(targetMachine, target.name);
            const sourceSpec = jobSpec(source) ?? {};
            const liveSpec = jobSpec(live) ?? {};

            const managed = await managedNames(copy);
            const liveKeys = keysOf(liveSpec.env);
            const missing = keysOf(sourceSpec.env).filter((key) => !liveKeys.includes(key) && !managed.includes(key));

            let reason: string | null = null;
            if (source === null) reason = `${copy.name} hasn’t deployed yet.`;
            else if (live === null) reason = `${target.name} hasn’t deployed yet.`;
            else if (blank(sourceSpec.repo ?? null)) reason = `${copy.name} wasn’t deployed from code.`;
            else if (Deploys.fromUpload(String(sourceSpec.repo))) reason = `${copy.name} runs uploaded code, which can’t be promoted.`;

            const same = (sourceSpec.commit ?? null) === (liveSpec.commit ?? null);
            rows.push({
                app: target.name,
                machine: targetMachine.name,
                from: liveSpec.commit !== undefined && liveSpec.commit !== null ? String(liveSpec.commit).slice(0, 7) : null,
                to: sourceSpec.commit !== undefined && sourceSpec.commit !== null ? String(sourceSpec.commit).slice(0, 7) : null,
                repo: (sourceSpec.repo ?? null) !== (liveSpec.repo ?? null),
                missing,
                ready: reason === null && !same,
                reason: reason ?? (same ? 'Already at this code.' : null),
            });
        }

        return rows;
    }

    /**
     * Nobody reads what an unattended promote (a workflow step) is about to move, so into an app
     * that runs its repository's own Compose file it takes only code that already runs that way
     * from the same repository: a deploy that needed the access the target does.
     */
    async promote(from: ProjectEnvironment, to: ProjectEnvironment, user: User, unattended = false): Promise<{ deployed: Record<string, DaemonJob>; blocked: Record<string, string> }> {
        const ready: [string, Machine, Spec][] = [];
        const blocked: Record<string, string> = {};
        for (const [copy, target] of await this.pairs(from, to)) {
            const targetMachine = await target.related<Machine>('machine');
            const source = await Deploys.lastDeploy(await copy.related<Machine>('machine'), copy.name);
            const live = await Placement.latestDeploy(targetMachine, target.name);
            const sourceSpec = jobSpec(source) ?? {};
            const spec: Spec = { ...(jobSpec(live) ?? {}) };
            let reason: string | null = null;
            if ((await copy.machineMoved()) || (await target.machineMoved())) reason = `${target.name} is on a machine that moved to another workspace.`;
            else if (source === null) reason = `${copy.name} hasn’t deployed yet.`;
            else if (live === null) reason = `${target.name} hasn’t deployed yet.`;
            else if (blank(sourceSpec.repo ?? null)) reason = `${copy.name} wasn’t deployed from code.`;
            else if (Deploys.fromUpload(String(sourceSpec.repo))) reason = `${copy.name} runs uploaded code, which can’t be promoted.`;
            else if (unattended && HostControl.composeFromRepo(spec) && !(HostControl.composeFromRepo(sourceSpec) && HostControl.sameRepo(sourceSpec.repo, spec.repo))) {
                reason = `${target.name} runs its repository’s own Compose file, which can control Docker on the machine (root access), and ${copy.name} doesn’t run that repository’s Compose file. Promote it from the project’s page.`;
            }

            if (reason === null && (sourceSpec.commit ?? null) === (spec.commit ?? null)) continue;
            reason ??= await this.queue.unavailable(targetMachine, 'deploy');
            if (reason !== null) {
                blocked[target.name] = reason;
                continue;
            }

            spec.repo = sourceSpec.repo;
            spec.commit = sourceSpec.commit;
            if (sourceSpec.dockerfile !== undefined && sourceSpec.dockerfile !== null) {
                spec.dockerfile = sourceSpec.dockerfile;
            }
            spec.env = isRecord(spec.env) || Array.isArray(spec.env) ? { ...(spec.env as Record<string, unknown>) } : {};
            ready.push([target.name, targetMachine, spec]);
        }

        if (Object.keys(blocked).length > 0) return { deployed: {}, blocked };

        const deployed: Record<string, DaemonJob> = {};
        for (const [name, machine, spec] of ready) {
            try {
                deployed[name] = await this.queue.deploy(machine, user, spec);
            } catch (e) {
                if (!(e instanceof RuntimeException)) throw e;
                blocked[name] = e.message;
            }
        }

        return { deployed, blocked };
    }

    static related(a: ProjectEnvironment, b: ProjectEnvironment): boolean {
        return a.id !== b.id && (a.source_id === b.id || b.source_id === a.id);
    }

    private async pairs(from: ProjectEnvironment, to: ProjectEnvironment): Promise<[ProjectNode, ProjectNode][]> {
        const targets = (await to.nodes().where('kind', 'app').with('machine').get()) as ProjectNode[];
        const pairs: [ProjectNode, ProjectNode][] = [];
        for (const copy of (await from.nodes().where('kind', 'app').with('machine').get()) as ProjectNode[]) {
            const target = targets.find((t) => t.id === copy.origin_id || t.origin_id === copy.id);
            if (target !== undefined) pairs.push([copy, target]);
        }

        return pairs;
    }

    private async copyResource(environment: ProjectEnvironment, node: ProjectNode, machine: Machine, suffix: string, copyData: boolean, user: User): Promise<ProjectNode> {
        let slug = node.template;
        const deploy = await Deploys.lastDeploy(await node.related<Machine>('machine'), node.name);
        if (slug === null) {
            slug = deploy !== null ? this.connections.templateOf(deploy) : null;
        }
        const template = slug !== null ? this.catalog.find(slug) : null;
        if (template === null) {
            throw new RuntimeException('it wasn’t added from a template ServerOS can copy.');
        }
        const reason = await this.queue.unavailable(machine, 'deploy');
        if (reason !== null) throw new RuntimeException(reason);

        const name = await Placement.freeName(machine, `${node.name}-${suffix}`);
        const deployment = await TemplateDeployment.make(template, machine, {
            service: name,
            port: await Placement.freePort(machine, template.port),
            env: [],
            // The version it runs (one moved from Dokploy keeps Dokploy's), so its data loads into the copy.
            tag: TemplateDeployment.tagOf(template, ((deploy?.command as Record<string, unknown> | null)?.job ?? null) as Record<string, unknown> | null),
        });
        await this.queue.deploy(machine, user, deployment.job());

        const copyable = copyData && (['postgres', 'mysql', 'mariadb', 'mongodb'] as string[]).includes(template.slug);

        return Environments.node(environment, {
            machine_id: machine.id,
            name,
            kind: node.kind,
            template: template.slug,
            origin_id: node.id,
            data_state: copyable ? 'waiting' : null,
            data_error: copyable ? 'Waiting for it to finish deploying.' : null,
        });
    }

    private async copyApp(environment: ProjectEnvironment, node: ProjectNode, machine: Machine, suffix: string, user: User, adjust: AdjustApp | null): Promise<[ProjectNode, string[]]> {
        const last = await Deploys.lastDeploy(await node.related<Machine>('machine'), node.name);
        if (last === null || !last.isRetryable()) {
            throw new RuntimeException('it has no deploy to copy.');
        }
        const reason = await this.queue.unavailable(machine, 'deploy');
        if (reason !== null) throw new RuntimeException(reason);

        let spec: Spec = { ...(jobSpec(last) ?? {}) };
        const name = await Placement.freeName(machine, `${node.name}-${suffix}`);
        const env = asStrings(spec.env);
        const dropped: string[] = [];
        for (const [key, value] of Object.entries(env)) {
            if (await this.pointsAtOriginal(node, key, value)) dropped.push(key);
        }
        spec.service = name;
        spec.domains = [];
        spec.env = Object.fromEntries(Object.entries(env).filter(([key]) => !dropped.includes(key)));
        if (adjust !== null) {
            spec = await adjust(spec, node);
        }
        await this.queue.deploy(machine, user, spec);

        const copy = await Environments.node(environment, {
            machine_id: machine.id,
            name,
            kind: 'app',
            origin_id: node.id,
        });

        return [copy, dropped];
    }

    private async pointsAtOriginal(appNode: ProjectNode, name: string, value: string): Promise<boolean> {
        const managed = await managedNames(appNode);
        if (managed.includes(name) || Environments.CONNECTION.test(name)) return true;
        for (const secret of await this.originalSecrets(appNode)) {
            if (value.includes(secret)) return true;
        }

        return false;
    }

    private async originalSecrets(appNode: ProjectNode): Promise<string[]> {
        const key = Math.trunc(Number(appNode.environment_id ?? 0));
        const cached = this.secretsByEnvironment.get(key);
        if (cached !== undefined) return cached;

        const secrets: string[] = [];
        const resources = (await ProjectNode.query().where('environment_id', appNode.environment_id).where('kind', '!=', 'app').with('machine').get()) as ProjectNode[];
        for (const resource of resources) {
            const env = asStrings(jobSpec(await Deploys.lastDeploy(await resource.related<Machine>('machine'), resource.name))?.env);
            for (const [name, value] of Object.entries(env)) {
                if (/PASSWORD|SECRET|KEY|TOKEN/.test(name) && Buffer.byteLength(value) >= 6 && !secrets.includes(value)) secrets.push(value);
            }
        }
        this.secretsByEnvironment.set(key, secrets);

        return secrets;
    }

    private static async node(environment: ProjectEnvironment, attributes: Record<string, unknown>): Promise<ProjectNode> {
        const node = new ProjectNode();
        await node.forceFill({ ...attributes, project_id: environment.project_id, environment_id: environment.id }).save();

        return node;
    }

    private async removeFromMachine(node: ProjectNode, user: User): Promise<boolean> {
        if (await node.machineMoved()) return true;
        const machine = await node.related<Machine>('machine');
        const pending = await DaemonJob.query()
            .where('machine_id', node.machine_id)
            .where('kind', 'deploy')
            .where('service', node.name)
            .whereIn('state', ['queued', 'running'])
            .exists();
        const containers = Placement.containers(machine, node.name).filter((service) => String(service.key ?? '').startsWith('docker:'));
        if (containers.length === 0 && !pending) return true;
        if (containers.length === 0 || (await this.queue.unavailable(machine)) !== null || node.removing_at?.gt(now().subMinutes(10))) {
            return false;
        }

        for (const service of containers) {
            const key = String(service.key);
            try {
                await this.queue.queue(machine, user, 'service_remove', { type: 'service_remove', service: key, delete_data: true, delete_adopted_volumes: false }, key);
            } catch (e) {
                if (!(e instanceof RuntimeException)) throw e;
                report(e);
            }
        }
        await node.forceFill({ removing_at: now() }).save();

        return false;
    }
}
