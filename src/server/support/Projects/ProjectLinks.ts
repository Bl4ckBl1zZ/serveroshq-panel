/**
 * App\Support\Projects\ProjectLinks (app/Support/Projects/ProjectLinks.php): an app connected
 * to a project's database, cache, storage or websockets. Connecting deploys the app again with
 * the settings the resource's template gives (over Docker's bridge on one machine, over the
 * project network across two); disconnecting takes them out again.
 */
import { app } from '@/server/laravel/container';
import { __ } from '@/server/laravel/translator';
import { report } from '@/server/log';
import { DaemonJob } from '@/server/models/DaemonJob';
import { DeploySource } from '@/server/models/DeploySource';
import type { Machine } from '@/server/models/Machine';
import type { Project } from '@/server/models/Project';
import { ProjectLink } from '@/server/models/ProjectLink';
import type { ProjectMachine } from '@/server/models/ProjectMachine';
import { ProjectNode } from '@/server/models/ProjectNode';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Deploys } from '@/server/mcp/tools/Deploy/Deploys';
import { DaemonFacts } from '@/server/support/DaemonFacts';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { SecretReferences } from '@/server/support/Integrations/OpenBao/SecretReferences';
import { looseEquals, mbSubstr } from '@/server/support/Integrations/php';
import { Connections } from './Connections';
import { Placement } from './Placement';

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

/** (array) of a decoded JSON value. */
function asMap(value: unknown): Record<string, unknown> {
    return isRecord(value) || Array.isArray(value) ? { ...(value as Record<string, unknown>) } : {};
}

export function jobSpec(job: DaemonJob | null | undefined): Record<string, unknown> | null {
    if (job === null || job === undefined) return null;
    const command = isRecord(job.command) ? job.command : {};
    return isRecord(command.job) ? command.job : null;
}

export class ProjectLinks {
    static readonly KEY = 'App\\Support\\Projects\\ProjectLinks';

    constructor(
        private readonly queueOverride: DaemonJobQueue | null = null,
        private readonly connectionsOverride: Connections | null = null,
    ) {}

    static make(): ProjectLinks {
        return app.make<ProjectLinks>(ProjectLinks.KEY, () => new ProjectLinks());
    }

    private get queue(): DaemonJobQueue {
        return this.queueOverride ?? DaemonJobQueue.make();
    }

    private get connections(): Connections {
        return this.connectionsOverride ?? Connections.make();
    }

    async connect(link: ProjectLink, user: User): Promise<void> {
        const appNode = await link.related<ProjectNode>('app');
        const resource = await link.related<ProjectNode>('resource');
        const project = await link.related<Project>('project');
        const appMachine = await appNode.related<Machine>('machine');
        const resourceMachine = await resource.related<Machine>('machine');
        if (appMachine.workspace_id !== project.workspace_id || resourceMachine.workspace_id !== project.workspace_id) {
            await link.forceFill({ state: 'failed', error: 'One of its machines moved to another workspace.' }).save();

            return;
        }

        if ((await this.lastDeploy(appNode)) === null) {
            await link.forceFill({ state: 'pending', error: null }).save();

            return;
        }

        const resourceDeploy = await this.lastDeploy(resource);
        const template = resource.template ?? (resourceDeploy !== null ? this.connections.templateOf(resourceDeploy) : null);
        if (resourceDeploy === null || template === null) {
            await link.forceFill({ state: 'pending', error: null }).save();

            return;
        }

        const host = await this.host(project, appNode, resource, template);
        if (host === null) {
            await link.forceFill({ state: 'pending', error: null }).save();

            return;
        }

        const spec = asMap(jobSpec(resourceDeploy));
        const current = asMap(jobSpec(await Placement.latestDeploy(appMachine, appNode.name))?.env);
        let set: Record<string, string>;
        try {
            set = this.connections.env(template, spec, host, await SecretReferences.usedBy(await project.related<Workspace>('workspace')), current);
        } catch (e) {
            if (!(e instanceof RuntimeException)) throw e;
            await link.forceFill({ state: 'failed', error: mbSubstr(e.message, 0, 500) }).save();

            return;
        }
        // A URL left out because it would be built from a secret reference goes, so the app never keeps an older one.
        // One the app holds as a reference of its own stays: that's how it gets the whole URL from OpenBao.
        const leftOut = Object.keys(this.connections.env(template, spec, host)).filter((name) => !(name in set) && !SecretReferences.isReference(current[name] ?? null));
        await this.write(link, appNode, set, leftOut, user, Object.keys(set));
    }

    /**
     * What an applied link left out, for the project page: a connection URL can't be built when
     * the database's login is a reference to a secret in OpenBao, so the link takes any such URL
     * off the app (one the app set by hand included) and says applied all the same. Nothing when
     * the app holds each one as a reference of its own, or when nothing was left out.
     */
    async note(link: ProjectLink, openBao: boolean): Promise<string | null> {
        if (link.state !== 'applied' || !openBao) return null;
        const appNode = await link.related<ProjectNode>('app');
        const resource = await link.related<ProjectNode>('resource');
        const resourceDeploy = await this.lastDeploy(resource);
        const template = resource.template ?? (resourceDeploy !== null ? this.connections.templateOf(resourceDeploy) : null);
        if (resourceDeploy === null || template === null) return null;
        const spec = asMap(jobSpec(resourceDeploy));
        const current = asMap(jobSpec(await Placement.latestDeploy(await appNode.related<Machine>('machine'), appNode.name))?.env);
        let left: string[];
        try {
            const built = Object.keys(this.connections.env(template, spec, 'host', true, current));
            left = Object.keys(this.connections.env(template, spec, 'host')).filter((name) => !built.includes(name));
        } catch (e) {
            if (!(e instanceof RuntimeException)) throw e;

            return null;
        }
        left = left.filter((name) => !SecretReferences.isReference(current[name] ?? null));
        if (left.length === 0) return null;

        return __(':urls for :app can’t be built, because the database’s login is kept in OpenBao, which ServerOS never reads. Give :app the whole value as a reference to a secret (bao://…), or give the database a plain login.', {
            urls: left.join(', '),
            app: appNode.name,
        });
    }

    async disconnect(link: ProjectLink, user: User): Promise<void> {
        const names = Array.isArray(link.env) ? link.env.map(String) : isRecord(link.env) ? Object.values(link.env).map(String) : [];
        if (link.state === 'applied' && names.length > 0) {
            try {
                await this.write(link, await link.related<ProjectNode>('app'), {}, names, user, []);
            } catch (e) {
                if (!(e instanceof RuntimeException)) throw e;
                report(e);
            }
        }
    }

    async retry(project: Project, user: User): Promise<void> {
        for (const link of await project.links().where('state', '!=', 'applied').get()) {
            await this.connect(link as ProjectLink, user);
        }
    }

    async deployFinished(job: DaemonJob): Promise<void> {
        const user = job.kind === 'deploy' && job.state === 'succeeded' && typeof job.service === 'string' ? await job.related<User | null>('user') : null;
        if (user === null) return;

        const nodes = await ProjectNode.query().where('machine_id', job.machine_id).where('name', job.service).get();
        for (const node of nodes) {
            const column = node.isApp() ? 'app_node_id' : 'resource_node_id';
            for (const link of await ProjectLink.query().where(column, node.id).where('state', '!=', 'applied').get()) {
                await this.connect(link, user);
            }
        }
    }

    /**
     * The port a project's database or service listens on, from its own deploy: an app's deploy
     * under the same name never says, and a port the machine keeps for itself is never one.
     */
    async port(resource: ProjectNode): Promise<number | null> {
        let deploy: DaemonJob | null;
        if (resource.isApp()) {
            deploy = await Placement.latestDeploy(await resource.related<Machine>('machine'), resource.name);
        } else {
            const { AppDeploys } = await import('@/server/support/Deploys/AppDeploys');
            const recent = (await DaemonJob.query()
                .where('machine_id', resource.machine_id)
                .where('kind', 'deploy')
                .where('service', resource.name)
                .whereIn('state', ['queued', 'running', 'succeeded'])
                .latest()
                .limit(20)
                .get()) as DaemonJob[];
            deploy = recent.find((job) => !AppDeploys.isApp(isRecord(job.command) ? job.command.job ?? null : null)) ?? null;
        }
        const spec = jobSpec(deploy);
        const env = isRecord(spec?.env) ? spec.env : {};
        const port = spec?.port ?? env.PORT ?? null;
        const { ProjectNetwork } = await import('./ProjectNetwork');

        return isNumeric(port) && ProjectNetwork.offers(Math.trunc(Number(port))) ? Math.trunc(Number(port)) : null;
    }

    private async lastDeploy(node: ProjectNode): Promise<DaemonJob | null> {
        return Deploys.lastDeploy(await node.related<Machine>('machine'), node.name);
    }

    private async host(project: Project, appNode: ProjectNode, resource: ProjectNode, template: string): Promise<string | null> {
        if (appNode.machine_id === resource.machine_id && (Connections.TEMPLATES[template]?.bridge ?? false)) {
            const machine = await resource.related<Machine>('machine');
            return DaemonFacts.dockerBridge((machine.facts ?? {}) as never);
        }

        const provider = (await project.members().where('machine_id', resource.machine_id).first()) as ProjectMachine | null;
        if (provider === null || provider.state !== 'up') return null;
        const { ProjectNetwork } = await import('./ProjectNetwork');
        if (!(await ProjectNetwork.isUp(project, await appNode.related<Machine>('machine')))) return null;

        return provider.setRelation('project', project).address();
    }

    private async write(link: ProjectLink, appNode: ProjectNode, set: Record<string, string>, remove: string[], user: User, remember: string[]): Promise<void> {
        const machine = await appNode.related<Machine>('machine');
        const project = await link.related<Project>('project');
        if (machine.workspace_id !== project.workspace_id) return;

        const last = await Placement.latestDeploy(machine, appNode.name);
        if (last === null || !last.isRetryable()) {
            await link.forceFill({ state: 'failed', error: `${appNode.name} has no deploy to change yet. Deploy it, then connect it again.` }).save();

            return;
        }

        const spec = { ...(jobSpec(last) ?? {}) };
        const repo = String(spec.repo ?? '');
        if (Deploys.fromUpload(repo) && !((await DeploySource.fromRepoUrl(repo))?.usable() ?? false)) {
            await link.forceFill({ state: 'failed', error: `The code uploaded for ${appNode.name}’s live version has been cleared. Upload it again, then connect it again.` }).save();

            return;
        }

        const env = asMap(spec.env);
        // A connection URL the app holds as an OpenBao reference of its own is never the link's: an older link
        // may have set a plain one there before the app swapped it, so it's neither removed nor remembered as the link's.
        // Anything else the link set, a reference to the database's password included, goes with it.
        const urls = this.connections.urlSettings();
        const own = (name: string) => urls.includes(name) && SecretReferences.isReference(env[name] ?? null);
        remove = remove.filter((name) => !own(name));
        const next: Record<string, unknown> = { ...env, ...set };
        for (const name of remove) delete next[name];
        if (looseEquals(next, env)) {
            const kept = (Array.isArray(link.env) ? link.env : isRecord(link.env) ? Object.values(link.env) : []).filter((name): name is string => typeof name === 'string' && !own(name));
            await link.forceFill({ state: 'applied', error: null, env: remember.length > 0 ? remember : kept }).save();

            return;
        }

        const reason = await this.queue.unavailable(machine, 'deploy');
        if (reason !== null) {
            await link.forceFill({ state: 'pending', error: reason }).save();

            return;
        }

        spec.env = next;
        try {
            await this.queue.deploy(machine, user, spec);
        } catch (e) {
            if (!(e instanceof RuntimeException)) throw e;
            await link.forceFill({ state: 'failed', error: mbSubstr(e.message, 0, 500) }).save();

            return;
        }
        await link.forceFill({ state: 'applied', error: null, env: remember }).save();
    }
}

/** PHP's is_numeric. */
export function isNumeric(value: unknown): boolean {
    if (typeof value === 'number') return Number.isFinite(value);
    if (typeof value !== 'string') return false;
    return /^\s*[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?\s*$/.test(value);
}
