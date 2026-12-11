/**
 * App\Http\Controllers\ProjectController (app/Http/Controllers/ProjectController.php): the
 * projects list and a project's canvas: its environments, the deploys on it, the connections
 * between apps and their databases, previews, promoting, and settings.
 */
import { Gate } from '@/server/auth/gate';
import { Rule } from '@/server/laravel/validation';
import { ValidationException } from '@/server/laravel/validation/ValidationException';
import { Activity } from '@/server/models/Activity';
import { GitHubInstallation } from '@/server/models/GitHubInstallation';
import type { Machine } from '@/server/models/Machine';
import type { Project } from '@/server/models/Project';
import { ProjectEnvironment } from '@/server/models/ProjectEnvironment';
import type { ProjectLink } from '@/server/models/ProjectLink';
import type { ProjectMachine } from '@/server/models/ProjectMachine';
import type { ProjectNode } from '@/server/models/ProjectNode';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { Audited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { AppReleases } from '@/server/support/Deploys/AppReleases';
import { DeployRequest } from '@/server/support/Deploys/DeployRequest';
import { filled, truthy } from '@/server/support/Deploys/php';
import { GitHubApp } from '@/server/support/GitHub/GitHubApp';
import { DokployInstalls } from '@/server/support/Imports/Dokploy/DokployInstalls';
import { Imports, type ImportPresent } from '@/server/support/Imports/Imports';
import { SecretReferences } from '@/server/support/Integrations/OpenBao/SecretReferences';
import { AppSettings } from '@/server/support/Projects/AppSettings';
import { Connections } from '@/server/support/Projects/Connections';
import { Environments } from '@/server/support/Projects/Environments';
import { Placement } from '@/server/support/Projects/Placement';
import { Previews } from '@/server/support/Projects/Previews';
import { ProjectActions } from '@/server/support/Projects/ProjectActions';
import { ProjectData } from '@/server/support/Projects/ProjectData';
import { ProjectFacts } from '@/server/support/Projects/ProjectFacts';
import { ProjectLinks } from '@/server/support/Projects/ProjectLinks';
import { ProjectNetwork } from '@/server/support/Projects/ProjectNetwork';
import { SavedViews } from '@/server/support/SavedViews/SavedViews';
import { Tags } from '@/server/support/Tags/Tags';
import { Inertia, inertia } from '../inertia';
import { back, toRoute } from '../redirect';
import type { Request } from '../Request';
import { abortUnless } from '../responses';
import type { Handler } from '../types';

export const audit: ControllerAudit = {
    store: Audited,
    update: Audited,
    destroy: Audited,
    addNode: Audited,
    removeNode: Audited,
    link: Audited,
    unlink: Audited,
    addResource: Audited,
    storeEnvironment: Audited,
    updateEnvironment: Audited,
    destroyEnvironment: Audited,
    refreshEnvironment: Audited,
    promote: Audited,
    updateSettings: Audited,
    updatePreviews: Audited,
};

type Bag = Record<string, unknown>;

async function appNodes() {
    const { AppNodes } = await import('@/server/support/Deploys/AppNodes');
    const { app } = await import('@/server/laravel/container');
    return app.make<InstanceType<typeof AppNodes>>('App\\Support\\Deploys\\AppNodes', () => new AppNodes()) as unknown as {
        leftProject(node: ProjectNode, user: User): Promise<void>;
    };
}

function owned(workspace: Workspace, project: Project): void {
    abortUnless(project.workspace_id === workspace.id, 404);
}

function scope(req: Request): { workspace: Workspace; project: Project; user: User } {
    const workspace = req.routeParameter<Workspace>('workspace');
    const project = req.routeParameter<Project>('project');
    owned(workspace, project);

    return { workspace, project, user: req.user<User>()! };
}

function networkState(states: string[]): string {
    if (states.length === 0) return 'none';
    if (states.includes('failed')) return 'failed';

    return states.every((state) => state === 'up') ? 'up' : 'pending';
}

/**
 * What the Dokploy import dialog offers: the machines to move to (those running Dokploy first in
 * mind), and the imports to go back to.
 */
async function importSetup(workspace: Workspace): Promise<{ machines: { id: number; name: string; dokploy: boolean }[]; imports: ImportPresent[] }> {
    const dokploy = await DokployInstalls.machines(workspace);
    const machines = (await workspace.machines().orderBy('name').get()) as Machine[];

    return {
        machines: machines.map((machine) => ({ id: machine.id, name: machine.name, dokploy: dokploy.includes(machine.id) })),
        imports: await Imports.recent(workspace),
    };
}

export const index: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const facts = new ProjectFacts();
    const projects = (await workspace.projects().with('environments', 'nodes.machine', 'members', 'tags').latest().get()) as Project[];
    const allNodes = projects.flatMap((project) => project.getRelation<ProjectNode[]>('nodes'));
    const known = await facts.nodes(allNodes);

    const rows: Bag[] = [];
    for (const project of projects) {
        const environments = project.getRelation<ProjectEnvironment[]>('environments');
        const nodes = project.getRelation<ProjectNode[]>('nodes');
        const first = environments[0] ?? null;
        const list: Bag[] = [];
        if (environments.length === 0) {
            list.push({ id: null, name: 'Production', preview: false, ...(await facts.summary(nodes, known)) });
        } else {
            for (const environment of environments) {
                list.push({
                    id: environment.id,
                    name: environment.name,
                    preview: environment.pull_request !== null,
                    ...(await facts.summary(
                        nodes.filter((node) => (node.environment_id ?? first?.id) === environment.id),
                        known,
                    )),
                });
            }
        }

        rows.push({
            id: project.id,
            uid: project.uid,
            name: project.name,
            network: networkState(project.getRelation<ProjectMachine[]>('members').map((member) => member.state)),
            createdAt: project.created_at?.toIso8601String() ?? null,
            environments: list,
            tags: await Tags.of(project),
        });
    }

    return inertia('workspace/Projects', {
        workspace: await workspace.toPageProps(),
        projects: rows,
        tags: await Tags.forPage(workspace),
        importSetup: Inertia.optional(async () => ((await Gate.forUser(req.user<User>()).allows('manageSettings', workspace)) ? importSetup(workspace) : null)),
        ...(await SavedViews.props(req, workspace, 'projects')),
    });
};

export const store: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    await Gate.forUser(req.user<User>()).authorize('manageMachines', workspace);
    const data = await req.validate({ name: ['required', 'string', 'max:80'] });

    const project = await ProjectActions.make().create(workspace, req.user<User>()!, String(data.name));

    return toRoute('workspace.projects.show', [workspace, project]);
};

export const show: Handler = async (req) => {
    const { workspace, project } = scope(req);
    const environments = Environments.make();
    const settings = AppSettings.make();
    const facts = new ProjectFacts();
    const links = ProjectLinks.make();
    const actions = ProjectActions.make();

    await project.production();
    await project.load('nodes.machine', 'links.app.machine', 'links.resource.machine', 'members.machine', 'environments', 'tags');
    const machines = (await workspace.machines().orderBy('name').get()) as Machine[];
    const nodes = project.getRelation<ProjectNode[]>('nodes');
    const projectEnvironments = project.getRelation<ProjectEnvironment[]>('environments');
    const onCanvas = nodes.map((node) => `${node.machine_id}/${node.name}`);
    const known = await facts.nodes(nodes);
    const openBao = await SecretReferences.usedBy(workspace);

    const nodeRows: Bag[] = [];
    for (const node of nodes) {
        const machine = node.getRelation<Machine>('machine');
        const containers = Placement.containers(machine, node.name);
        const fact = known[node.id];
        nodeRows.push({
            id: node.id,
            environment: node.environment_id,
            name: node.name,
            kind: node.kind,
            template: node.template,
            origin: node.origin_id,
            data:
                node.data_state === null
                    ? null
                    : { state: node.data_state, error: node.data_error, at: node.data_at?.toIso8601String() ?? null },
            machine: { id: node.machine_id, name: machine.name, provider: machine.provider || null },
            status: fact.running,
            failed: fact.failed,
            state: fact.state,
            software: fact.kind,
            image: fact.image,
            domain: node.isApp() ? fact.domain : null,
            href: containers.length === 0 ? null : workspace.url(`machines/${node.machine_id}/services/${String(containers[0].key)}`),
            port: node.isApp() ? fact.port : await links.port(node),
        });
    }

    const overview: Record<string, unknown> = {};
    for (const environment of projectEnvironments) {
        overview[String(environment.id)] = await facts.summary(
            nodes.filter((node) => node.environment_id === environment.id),
            known,
        );
    }

    const members: Bag[] = [];
    for (const member of project.getRelation<ProjectMachine[]>('members')) {
        const machine = member.getRelation<Machine>('machine');
        members.push({
            machine: member.machine_id,
            name: machine.name,
            provider: machine.provider || null,
            address: await member.setRelation('project', project).address(),
            state: member.state,
            error: member.error,
        });
    }

    const linkRows: Bag[] = [];
    for (const link of project.getRelation<ProjectLink[]>('links')) {
        linkRows.push({
            id: link.id,
            app: link.app_node_id,
            resource: link.resource_node_id,
            state: link.state,
            error: link.error,
            note: await links.note(link, openBao),
            env: link.env ?? [],
        });
    }

    const previewSettings = Previews.settings(project);
    const notes = req.session().get<unknown>('project_notes', []);

    return inertia('workspace/ProjectShow', {
        workspace: await workspace.toPageProps(),
        project: {
            id: project.id,
            uid: project.uid,
            name: project.name,
            cidr: project.cidr(),
            tags: await Tags.of(project),
        },
        tags: await Tags.forPage(workspace),
        environments: projectEnvironments.map((environment) => ({
            id: environment.id,
            name: environment.name,
            source: environment.source_id,
            pullRequest: environment.pull_request,
            head: environment.head ? environment.head.slice(0, 7) : null,
            refresh: environment.attr<string | null>('refresh') ?? null,
            refreshedAt: environment.refreshed_at?.toIso8601String() ?? null,
        })),
        nodes: nodeRows,
        overview: Object.keys(overview).length === 0 ? [] : overview,
        links: linkRows,
        members,
        candidates: Inertia.optional(async () => {
            const candidates: Bag[] = [];
            for (const machine of machines) {
                for (const deploy of await actions.deployed(machine)) {
                    if (onCanvas.includes(`${machine.id}/${deploy.name}`)) continue;
                    candidates.push({ ...deploy, machine: { id: machine.id, name: machine.name } });
                }
            }
            return candidates;
        }),
        machines: machines.map((machine) => ({ id: machine.id, name: machine.name, provider: machine.provider || null })),
        resourceKinds: Object.entries(Connections.DEFAULTS).map(([kind, template]) => ({ kind, template })),
        copyable: [...ProjectData.COPYABLE],
        notes: (Array.isArray(notes) ? notes : notes !== null && typeof notes === 'object' ? Object.values(notes) : [notes]).map((note) => String(note ?? '')),
        previews: {
            enabled: previewSettings.enabled,
            repo: previewSettings.repo,
            machine: previewSettings.machine_id,
            copyData: previewSettings.copy_data,
            domain: previewSettings.domain,
            limit: previewSettings.limit,
            open: projectEnvironments.filter((environment) => environment.pull_request !== null).length,
            max: Previews.MAX,
            github: (await GitHubApp.enabled()) && (await GitHubInstallation.query().where('workspace_id', project.workspace_id).exists()),
        },
        repos: Inertia.optional(() => Previews.repos(project)),
        promotion: Inertia.optional(async () => {
            const from = projectEnvironments.find((environment) => environment.id === (Math.trunc(Number(req.queryParam('from'))) || 0)) ?? null;
            const to = projectEnvironments.find((environment) => environment.id === (Math.trunc(Number(req.queryParam('to'))) || 0)) ?? null;

            return from && to && from.id !== to.id ? environments.plan(from, to) : [];
        }),
        settings: Inertia.optional(async () => {
            const node = nodes.find((n) => n.id === (Math.trunc(Number(req.queryParam('app'))) || 0)) ?? null;

            return node?.isApp() ? settings.read(node) : null;
        }),
    });
};

export const update: Handler = async (req) => {
    const { workspace, project } = scope(req);
    await Gate.forUser(req.user<User>()).authorize('manageMachines', workspace);
    const data = await req.validate({ name: ['required', 'string', 'max:80'] });

    const from = project.name;
    await project.forceFill({ name: String(data.name).trim() }).save();
    await Activity.record(workspace, 'project.rename', project.name, null, null, { from });

    return back();
};

export const destroy: Handler = async (req) => {
    const { workspace, project, user } = scope(req);
    await Gate.forUser(user).authorize('manageMachines', workspace);

    // Its apps' copies on other machines go with the network they share.
    const nodes = await appNodes();
    for (const node of await project.nodes().get()) {
        await nodes.leftProject(node, user);
    }
    await ProjectNetwork.make().teardown(project, user);
    await Activity.record(workspace, 'project.delete', project.name);
    await project.delete();

    return toRoute('workspace.projects.index', workspace);
};

export const addNode: Handler = async (req) => {
    const { workspace, project, user } = scope(req);
    await Gate.forUser(user).authorize('manageMachines', workspace);
    const data = await req.validate({
        machine: ['required', 'integer', Rule.exists('machines', 'id').where('workspace_id', workspace.id)],
        name: ['required', 'string', 'max:63'],
        environment: ['nullable', 'integer'],
    });

    const actions = ProjectActions.make();
    const environment = await actions.environment(project, data.environment ?? null);
    const machine = (await workspace.machines().findOrFail(Math.trunc(Number(data.machine)))) as Machine;
    await actions.addExisting(project, user, machine, String(data.name), environment);

    return back();
};

export const removeNode: Handler = async (req) => {
    const { workspace, project, user } = scope(req);
    const node = req.routeParameter<ProjectNode>('node');
    abortUnless(node.project_id === project.id, 404);
    await Gate.forUser(user).authorize('manageMachines', workspace);
    const data = await req.validate({
        delete: ['nullable', 'boolean'],
        delete_data: ['nullable', 'boolean'],
        confirm: ['nullable', 'string'],
    });
    const queue = DaemonJobQueue.make();
    const links = ProjectLinks.make();

    const machine = await node.related<Machine>('machine');
    let containers = truthy(data.delete ?? false) && !(await node.machineMoved()) ? Placement.containers(machine, node.name) : [];
    if (containers.length > 0) {
        if ((data.confirm ?? null) !== node.name) {
            throw ValidationException.withMessages({ confirm: 'Type its name to confirm.' });
        }
        const reason = await queue.unavailable(machine);
        if (reason !== null) {
            throw ValidationException.withMessages({ confirm: reason });
        }
        const retired = new Map<Record<string, unknown>, boolean>();
        for (const container of containers) retired.set(container, await AppReleases.retired(machine, container));
        containers = [...containers].sort((a, b) => Number(retired.get(b)) - Number(retired.get(a)));
        for (const [i, container] of containers.entries()) {
            const key = String(container.key);
            const deleteData = i === containers.length - 1 && truthy(data.delete_data ?? false);
            const job = { type: 'service_remove', service: key, delete_data: deleteData, delete_adopted_volumes: deleteData && (container.origin ?? null) !== 'created' };
            const details = (container.details ?? {}) as Bag;
            try {
                if ((details.managed ?? null) === 'true') {
                    await queue.queue(machine, user, 'service_remove', job, key);
                } else {
                    await queue.queue(machine, user, 'adopt', { type: 'adopt', service: key, dry_run: false }, key, 300, {
                        then: { kind: 'service_remove', job, service: key },
                    });
                }
            } catch (e) {
                if (!(e instanceof RuntimeException)) throw e;
                throw ValidationException.withMessages({ confirm: e.message });
            }
        }
    }

    for (const link of await project
        .links()
        .where((q) => q.where('app_node_id', node.id).orWhere('resource_node_id', node.id))
        .get()) {
        if (containers.length === 0 || !node.isApp()) {
            await links.disconnect(link as ProjectLink, user);
        }
        await link.delete();
    }
    await Activity.record(workspace, 'project.remove', `${node.name} from ${project.name}`, machine);
    await (await appNodes()).leftProject(node, user);
    await node.delete();
    await ProjectNetwork.make().sync(project, user);

    return back();
};

export const link: Handler = async (req) => {
    const { workspace, project, user } = scope(req);
    await Gate.forUser(user).authorize('manageMachines', workspace);
    const data = await req.validate({
        app: ['required', 'integer'],
        resource: ['required', 'integer'],
    });

    const appNode = (await project.nodes().findOrFail(Math.trunc(Number(data.app)))) as ProjectNode;
    const resource = (await project.nodes().findOrFail(Math.trunc(Number(data.resource)))) as ProjectNode;
    await ProjectActions.make().link(project, user, appNode, resource);

    return back();
};

export const unlink: Handler = async (req) => {
    const { workspace, project, user } = scope(req);
    const projectLink = req.routeParameter<ProjectLink>('link');
    abortUnless(projectLink.project_id === project.id, 404);
    await Gate.forUser(user).authorize('manageMachines', workspace);

    const appNode = await projectLink.related<ProjectNode>('app');
    const resource = await projectLink.related<ProjectNode>('resource');
    await Activity.record(workspace, 'project.unlink', `${appNode.name} → ${resource.name}`);
    await ProjectLinks.make().disconnect(projectLink, user);
    await projectLink.delete();
    await ProjectNetwork.make().sync(project, user);

    return back();
};

export const addResource: Handler = async (req) => {
    const { workspace, project, user } = scope(req);
    await Gate.forUser(user).authorize('manageMachines', workspace);
    const data = await req.validate({
        kind: ['required', Rule.in(Object.keys(Connections.DEFAULTS))],
        machine: ['required', 'integer', Rule.exists('machines', 'id').where('workspace_id', workspace.id)],
        environment: ['nullable', 'integer'],
    });
    const actions = ProjectActions.make();
    const environment = await actions.environment(project, data.environment ?? null);
    const machine = (await workspace.machines().findOrFail(Math.trunc(Number(data.machine)))) as Machine;
    await actions.addResource(project, user, String(data.kind), machine, environment);

    return back();
};

export const storeEnvironment: Handler = async (req) => {
    const { workspace, project, user } = scope(req);
    await Gate.forUser(user).authorize('manageMachines', workspace);
    const data = await req.validate({
        name: ['required', 'string', 'max:40', Rule.unique('project_environments', 'name').where('project_id', project.id)],
        source: ['required', 'integer'],
        machines: ['array'],
        'machines.*': ['integer', Rule.exists('machines', 'id').where('workspace_id', workspace.id)],
        copy_data: ['boolean'],
    });

    const source = await ProjectActions.make().environment(project, data.source);
    const machines = new Map<number, Machine>();
    const given = data.machines;
    for (const [from, to] of Object.entries(given !== null && typeof given === 'object' ? (given as Bag) : {})) {
        machines.set(Math.trunc(Number(from)) || 0, (await workspace.machines().findOrFail(Math.trunc(Number(to)))) as Machine);
    }

    const targets: Machine[] = [];
    for (const node of await source.nodes().get()) {
        const target = machines.get(node.machine_id) ?? (await node.related<Machine>('machine'));
        if (!targets.some((t) => t.id === target.id)) targets.push(target);
    }
    for (const target of targets) {
        await DeployRequest.assertDocker(target, user);
    }

    const [environment, skipped] = await Environments.make().create(project, source, String(data.name).trim(), machines, truthy(data.copy_data ?? false), user);
    await Activity.record(workspace, 'project.environment', `${environment.name} in ${project.name}`, null, null, { from: source.name });

    return back().with('project_notes', skipped);
};

export const updateEnvironment: Handler = async (req) => {
    const { workspace, project, user } = scope(req);
    const environment = req.routeParameter<ProjectEnvironment>('environment');
    abortUnless(environment.project_id === project.id, 404);
    await Gate.forUser(user).authorize('manageMachines', workspace);
    const data = await req.validate({
        name: ['sometimes', 'required', 'string', 'max:40', Rule.unique('project_environments', 'name').where('project_id', project.id).ignore(environment.id)],
        refresh: ['sometimes', 'nullable', Rule.in([...ProjectEnvironment.REFRESH])],
    });
    const hasRefresh = Object.prototype.hasOwnProperty.call(data, 'refresh');
    if (hasRefresh && data.refresh !== null && data.refresh !== undefined && environment.source_id === null) {
        throw ValidationException.withMessages({ refresh: 'Only a copy of another environment can have its data copied again.' });
    }

    const changes: Bag = {};
    if (data.name !== undefined && data.name !== null && String(data.name).trim() !== '') changes.name = String(data.name).trim();
    if (hasRefresh) changes.refresh = data.refresh ?? null;
    await environment.forceFill(changes).save();
    await Activity.record(workspace, 'project.environment_update', `${environment.name} in ${project.name}`, null, null, hasRefresh ? { refresh: data.refresh ?? 'off' } : {});

    return back();
};

export const destroyEnvironment: Handler = async (req) => {
    const { workspace, project, user } = scope(req);
    const environment = req.routeParameter<ProjectEnvironment>('environment');
    abortUnless(environment.project_id === project.id, 404);
    await Gate.forUser(user).authorize('manageMachines', workspace);
    if (environment.id === (await project.production()).id) {
        throw ValidationException.withMessages({ environment: 'The first environment stays as long as the project does.' });
    }
    const data = await req.validate({ remove_services: ['boolean'] });

    await Activity.record(workspace, 'project.environment_delete', `${environment.name} in ${project.name}`, null, null, { services: truthy(data.remove_services ?? false) });
    await Environments.make().remove(environment, truthy(data.remove_services ?? false), user);

    return back();
};

export const refreshEnvironment: Handler = async (req) => {
    const { workspace, project, user } = scope(req);
    const environment = req.routeParameter<ProjectEnvironment>('environment');
    abortUnless(environment.project_id === project.id, 404);
    await Gate.forUser(user).authorize('manageMachines', workspace);
    if (environment.source_id === null) {
        throw ValidationException.withMessages({ environment: 'This environment wasn’t copied from another, so there’s nothing to copy its data from.' });
    }

    const count = (await ProjectData.make().refresh(environment, user)).length;
    const source = await environment.related<ProjectEnvironment | null>('source');
    await Activity.record(workspace, 'project.refresh', `${environment.name} in ${project.name}`, null, null, { from: source?.name ?? null });
    if (count === 0) {
        throw ValidationException.withMessages({ environment: 'There’s no database in it to copy into.' });
    }

    return back();
};

export const promote: Handler = async (req) => {
    const { workspace, project, user } = scope(req);
    await Gate.forUser(user).authorize('manageMachines', workspace);
    const data = await req.validate({ from: ['required', 'integer'], to: ['required', 'integer', 'different:from'] });

    const actions = ProjectActions.make();
    const from = await actions.environment(project, data.from);
    const to = await actions.environment(project, data.to);
    if (!Environments.related(from, to)) {
        throw ValidationException.withMessages({ to: `${from.name} wasn’t copied from ${to.name}, or the other way round, so their apps don’t pair up.` });
    }
    const { deployed: apps, blocked } = await Environments.make().promote(from, to, user);
    if (Object.keys(blocked).length > 0) {
        throw ValidationException.withMessages({
            from: `Nothing was promoted. ${Object.entries(blocked)
                .map(([appName, why]) => `${appName}: ${why}`)
                .join(' ')}`,
        });
    }
    if (Object.keys(apps).length === 0) {
        throw ValidationException.withMessages({ from: 'Nothing to promote: every app is already at that code.' });
    }
    await Activity.record(workspace, 'project.promote', `${from.name} to ${to.name} in ${project.name}`, null, null, { apps: Object.keys(apps) });

    return back();
};

export const updateSettings: Handler = async (req) => {
    const { workspace, project, user } = scope(req);
    const node = req.routeParameter<ProjectNode>('node');
    abortUnless(node.project_id === project.id && node.isApp() && !(await node.machineMoved()), 404);
    await Gate.forUser(user).authorize('manageMachines', workspace);
    const data = await req.validate({
        set: ['array', 'max:50'],
        'set.*': ['nullable', 'string', 'max:10000'],
        remove: ['array', 'max:50'],
        'remove.*': ['string', 'max:128'],
    });

    const set: Record<string, string> = {};
    for (const [key, value] of Object.entries((data.set ?? {}) as Bag)) set[key] = value === null || value === undefined ? '' : String(value);
    const remove = Object.values((data.remove ?? {}) as Bag).map((value) => String(value));
    const changed = await AppSettings.make().write(node, set, remove, user);
    if (changed.length === 0) {
        AuditContext.nothingChanged();
    } else {
        await Activity.record(workspace, 'project.settings', node.name, await node.related<Machine>('machine'), null, { names: changed });
    }

    return back();
};

export const updatePreviews: Handler = async (req) => {
    const { workspace, project, user } = scope(req);
    await Gate.forUser(user).authorize('manageMachines', workspace);
    const data = await req.validate(
        {
            enabled: ['required', 'boolean'],
            repo: ['required_if:enabled,true', 'nullable', 'string', 'max:200', 'regex:#^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$#'],
            machine: ['required_if:enabled,true', 'nullable', 'integer', Rule.exists('machines', 'id').where('workspace_id', workspace.id)],
            copy_data: ['boolean'],
            domain: ['nullable', 'string', 'max:200', 'regex:/^(?=.{4,200}$)([a-z0-9]([a-z0-9-]*[a-z0-9])?\\.)+[a-z]{2,}$/i'],
            limit: ['nullable', 'integer', 'min:1', `max:${Previews.MAX}`],
        },
        { 'repo.regex': 'Enter the repository as owner/name.', 'domain.regex': 'Enter a domain like preview.example.com.' },
    );

    const enabled = truthy(data.enabled);
    if (enabled && !(await GitHubInstallation.query().where('workspace_id', workspace.id).exists())) {
        throw ValidationException.withMessages({ repo: 'Connect GitHub first, from Settings, so ServerOS hears about pull requests.' });
    }
    if (enabled) {
        await DeployRequest.assertDocker((await workspace.machines().findOrFail(Math.trunc(Number(data.machine)))) as Machine, user);
    }

    const repo = String(data.repo ?? '')
        .trim()
        .toLowerCase();
    const before = Previews.settings(project);
    if (before.enabled && (!enabled || repo !== before.repo)) {
        await Previews.make().closeAll(project, user);
    }

    await project
        .forceFill({
            previews: {
                enabled,
                repo,
                machine_id: data.machine !== undefined && data.machine !== null ? Math.trunc(Number(data.machine)) : null,
                copy_data: truthy(data.copy_data ?? false),
                domain: filled(data.domain ?? null) ? String(data.domain).trim().toLowerCase() : null,
                limit: Math.trunc(Number(data.limit ?? Previews.DEFAULT_LIMIT)),
                user_id: user.id,
            },
        })
        .save();
    await Activity.record(workspace, 'project.previews', project.name, null, null, { enabled, repo: data.repo ?? null });

    return back();
};
