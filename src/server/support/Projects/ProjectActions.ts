/**
 * App\Support\Projects\ProjectActions (app/Support/Projects/ProjectActions.php): what the
 * project page and the Project MCP tools do: make a project, put a deploy on it, connect an app
 * to a resource, add a database, cache, storage or websockets from a template, and list what is
 * deployed on a machine.
 */
import { app } from '@/server/laravel/container';
import { ValidationException } from '@/server/laravel/validation/ValidationException';
import { Activity } from '@/server/models/Activity';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import { Project } from '@/server/models/Project';
import type { ProjectEnvironment } from '@/server/models/ProjectEnvironment';
import type { ProjectLink } from '@/server/models/ProjectLink';
import type { ProjectNode } from '@/server/models/ProjectNode';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { DeployRequest } from '@/server/support/Deploys/DeployRequest';
import { ServiceTemplateCatalog } from '@/server/support/ServiceTemplates/ServiceTemplateCatalog';
import { TemplateDeployment } from '@/server/support/ServiceTemplates/TemplateDeployment';
import { Connections } from './Connections';
import { Placement } from './Placement';
import { ProjectLinks } from './ProjectLinks';
import { ProjectNetwork } from './ProjectNetwork';

export interface DeployedService {
    name: string;
    kind: string;
    template: string | null;
}

const filled = (value: unknown): boolean => value !== null && value !== undefined && !(typeof value === 'string' && value.trim() === '') && !(Array.isArray(value) && value.length === 0);

export class ProjectActions {
    static readonly KEY = 'App\\Support\\Projects\\ProjectActions';

    static make(): ProjectActions {
        return app.make<ProjectActions>(ProjectActions.KEY, () => new ProjectActions());
    }

    private get network(): ProjectNetwork {
        return ProjectNetwork.make();
    }

    private get links(): ProjectLinks {
        return ProjectLinks.make();
    }

    private get connections(): Connections {
        return Connections.make();
    }

    private get queue(): DaemonJobQueue {
        return DaemonJobQueue.make();
    }

    private get catalog(): ServiceTemplateCatalog {
        return ServiceTemplateCatalog.make();
    }

    async create(workspace: Workspace, user: User, name: string): Promise<Project> {
        const project = (await workspace.projects().create({ name: name.trim() })) as Project;
        if (project.id >= Project.MAX_NETWORKS) {
            await project.delete();
            throw ValidationException.withMessages({ name: 'No more projects can be made on this panel.' });
        }
        await project.production();
        await Activity.record(workspace, 'project.create', project.name, null, user);

        return project;
    }

    async addExisting(project: Project, user: User, machine: Machine, name: string, environment: ProjectEnvironment | null = null): Promise<ProjectNode> {
        environment ??= await project.production();
        const deploy = (await this.deployed(machine)).find((service) => service.name === name);
        if (deploy === undefined) {
            throw ValidationException.withMessages({ name: `“${name}” isn’t deployed on ${machine.name}.` });
        }

        const node = (await project
            .nodes()
            .firstOrCreate({ machine_id: machine.id, name: deploy.name }, { kind: deploy.kind, template: deploy.template, environment_id: environment.id })) as ProjectNode;
        await Activity.record(project.workspace_id, 'project.add', `${deploy.name} to ${project.name}`, machine, user);
        await this.network.sync(project, user);

        return node;
    }

    async link(project: Project, user: User, appNode: ProjectNode, resource: ProjectNode): Promise<ProjectLink> {
        if (!appNode.isApp() || resource.isApp()) {
            throw ValidationException.withMessages({ resource: 'Connect an app to a database, cache, storage or websockets.' });
        }
        if (appNode.environment_id !== resource.environment_id) {
            throw ValidationException.withMessages({ resource: 'An app only connects to services in its own environment.' });
        }

        const link = (await project.links().firstOrCreate({ app_node_id: appNode.id, resource_node_id: resource.id })) as ProjectLink;
        await Activity.record(project.workspace_id, 'project.link', `${appNode.name} → ${resource.name}`, null, user);
        await this.network.sync(project, user);
        await this.links.connect(await link.refresh(), user);

        return link.refresh();
    }

    async addResource(project: Project, user: User, kind: string, machine: Machine, environment: ProjectEnvironment | null = null): Promise<ProjectNode> {
        if (!Object.prototype.hasOwnProperty.call(Connections.DEFAULTS, kind)) {
            throw ValidationException.withMessages({ kind: 'Add a database, cache, storage or websockets.' });
        }
        environment ??= await project.production();
        const reason = await this.queue.unavailable(machine, 'deploy');
        if (reason !== null) {
            throw ValidationException.withMessages({ machine: reason });
        }

        const template = this.catalog.find(Connections.DEFAULTS[kind]);
        if (template === null) throw new RuntimeException(`No template for ${kind}.`);
        const name = await Placement.freeName(machine, `${project.uid}-${template.slug}`);
        const deployment = await TemplateDeployment.make(template, machine, {
            service: name,
            port: await Placement.freePort(machine, template.port),
            env: [],
        });

        await DeployRequest.assertDocker(machine, user);
        try {
            await this.queue.deploy(machine, user, deployment.job());
        } catch (e) {
            if (!(e instanceof RuntimeException)) throw e;
            throw ValidationException.withMessages({ machine: e.message });
        }

        const node = (await project.nodes().create({ machine_id: machine.id, environment_id: environment.id, name, kind, template: template.slug })) as ProjectNode;
        for (const appNode of await environment.nodes().where('kind', 'app').get()) {
            await project.links().firstOrCreate({ app_node_id: appNode.id, resource_node_id: node.id });
        }
        await Activity.record(project.workspace_id, 'project.resource', `${template.name} in ${project.name}`, machine, user);
        await this.network.sync(project, user);

        return node;
    }

    async environment(project: Project, id: unknown): Promise<ProjectEnvironment> {
        if (id === null || id === undefined || id === '') {
            return project.production();
        }

        return project
            .environments()
            .whereKey(Math.trunc(Number(id)) || 0)
            .firstOrFail();
    }

    async deployed(machine: Machine): Promise<DeployedService[]> {
        const jobs = await DaemonJob.query()
            .where('machine_id', machine.id)
            .where('kind', 'deploy')
            .where('state', 'succeeded')
            .whereNotNull('service')
            .latest()
            .limit(300)
            .get();

        const seen = new Set<string>();
        const deployed: DeployedService[] = [];
        for (const job of jobs) {
            const service = String(job.service);
            if (seen.has(service)) continue;
            seen.add(service);
            if (ProjectActions.status(machine, service) === null) continue;
            const template = this.connections.templateOf(job);
            const command = (job.command ?? {}) as Record<string, Record<string, unknown> | undefined>;
            const isApp = filled(command.job?.repo ?? null) || template === null;
            deployed.push({
                name: service,
                kind: isApp ? 'app' : Connections.TEMPLATES[template].kind,
                template: isApp ? null : template,
            });
        }

        return deployed;
    }

    static status(machine: Machine, name: string): string | null {
        const found = Placement.containers(machine, name);
        if (found.length === 0) return null;

        return found.some((service) => (service.status ?? null) === 'running') ? 'running' : 'stopped';
    }
}
