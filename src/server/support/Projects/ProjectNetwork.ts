/**
 * App\Support\Projects\ProjectNetwork (app/Support/Projects/ProjectNetwork.php): a project's
 * private WireGuard network. Each machine of the project is a member with a host number and a
 * listen port; every member is sent its peers and the ports it offers them, and a member that
 * comes up (with a new key) has the others sent their network again.
 */
import { app } from '@/server/laravel/container';
import { filterIp } from '@/server/laravel/ip';
import { report } from '@/server/log';
import { AppRemote } from '@/server/models/AppRemote';
import type { DaemonJob } from '@/server/models/DaemonJob';
import { DaemonJob as DaemonJobModel } from '@/server/models/DaemonJob';
import { Machine } from '@/server/models/Machine';
import { Project } from '@/server/models/Project';
import { ProjectLink } from '@/server/models/ProjectLink';
import { ProjectMachine } from '@/server/models/ProjectMachine';
import { ProjectNode } from '@/server/models/ProjectNode';
import type { User } from '@/server/models/User';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { mbSubstr } from '@/server/support/Integrations/php';
import type { ProjectLinks } from './ProjectLinks';

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

const filled = (value: unknown): boolean => value !== null && value !== undefined && !(typeof value === 'string' && value.trim() === '');

/** app(AppNodes::class), loaded lazily: AppNodes reaches DaemonJobQueue, which reaches back here. */
async function appNodes() {
    const { AppNodes } = await import('@/server/support/Deploys/AppNodes');
    return { AppNodes, nodes: app.make<InstanceType<typeof AppNodes>>('App\\Support\\Deploys\\AppNodes', () => new AppNodes()) };
}

export class ProjectNetwork {
    static readonly KEY = 'App\\Support\\Projects\\ProjectNetwork';

    private readonly queueOverride: DaemonJobQueue | null;
    private readonly linksOverride: ProjectLinks | null;

    constructor(queue: DaemonJobQueue | null = null, links: ProjectLinks | null = null) {
        this.queueOverride = queue;
        this.linksOverride = links;
    }

    static make(): ProjectNetwork {
        return app.make<ProjectNetwork>(ProjectNetwork.KEY, () => new ProjectNetwork());
    }

    private get queue(): DaemonJobQueue {
        return this.queueOverride ?? DaemonJobQueue.make();
    }

    private async links(): Promise<ProjectLinks> {
        if (this.linksOverride !== null) return this.linksOverride;
        const { ProjectLinks } = await import('./ProjectLinks');
        return ProjectLinks.make();
    }

    async sync(project: Project, user: User): Promise<void> {
        const onMachines = await project
            .nodes()
            .whereHas('machine', (query) => query.where('workspace_id', project.workspace_id))
            .pluck<number>('machine_id');
        // Machines an app of the project runs copies on join too.
        const machines = [...new Set([...onMachines, ...(await ProjectNetwork.copyMachines(project))].map(Number))];

        for (const gone of await project.members().whereNotIn('machine_id', machines).with('machine').get()) {
            await this.leave(gone as ProjectMachine, user, project);
        }

        for (const machineId of machines) {
            await this.member(project, machineId);
        }

        for (const member of await project.members().with('machine').get()) {
            (member as ProjectMachine).setRelation('project', project);
            await this.send(member as ProjectMachine, user);
        }
    }

    async teardown(project: Project, user: User): Promise<void> {
        for (const member of await project.members().with('machine').get()) {
            await this.leave(member as ProjectMachine, user, project);
        }
    }

    async jobFinished(job: DaemonJob): Promise<void> {
        const command = isRecord(job.command) ? job.command : {};
        const spec = isRecord(command.job) ? command.job : {};
        if ((spec.action ?? null) !== 'up') return;

        const project = await Project.query().where('uid', String(spec.network ?? '')).first();
        const member = project === null ? null : ((await project.members().where('machine_id', job.machine_id).with('machine').first()) as ProjectMachine | null);
        if (project === null || member === null) return;
        member.setRelation('project', project);

        const user = await job.related<User | null>('user');
        if (job.state !== 'succeeded') {
            if (user !== null) {
                const { nodes } = await appNodes();
                await (nodes as unknown as { networkFinished(job: DaemonJob, user: User): Promise<void> }).networkFinished(job, user);
            }
            const error = isRecord(job.error) && typeof job.error.message === 'string' ? job.error.message : 'The machine couldn’t set up the private network.';
            await member.forceFill({ state: 'failed', error: mbSubstr(String(error), 0, 500) }).save();

            return;
        }

        const result = isRecord(job.result) ? job.result : {};
        const key = result.public_key ?? null;
        const changed = typeof key === 'string' && key !== member.public_key;
        await member
            .forceFill({
                state: 'up',
                error: null,
                public_key: typeof key === 'string' ? key : member.public_key,
            })
            .save();

        if (user === null) return;

        if (changed) {
            for (const other of await project.members().whereKeyNot(member.id).with('machine').get()) {
                (other as ProjectMachine).setRelation('project', project);
                await this.send(other as ProjectMachine, user);
            }
        }

        await (await this.links()).retry(project, user);
        const { nodes } = await appNodes();
        await (nodes as unknown as { networkFinished(job: DaemonJob, user: User): Promise<void> }).networkFinished(job, user);
    }

    /** Machines the project's apps may run copies on, from each app's scaling. */
    static async copyMachines(project: Project): Promise<number[]> {
        const { EdgeProxyDriver } = await import('@/server/support/Deploys/LoadBalancing/EdgeProxyDriver');
        const ids: number[] = [];
        for (const node of (await project.nodes().with('machine').get()) as ProjectNode[]) {
            const machine = await node.related<Machine | null>('machine');
            const settings = machine?.app_settings ?? null;
            const app = isRecord(settings) ? settings[node.name] : null;
            const scaling = isRecord(app) ? app.scaling : null;
            const nodes = isRecord(scaling) ? scaling.nodes : null;
            const list = Array.isArray(nodes) ? nodes : isRecord(nodes) ? Object.values(nodes) : [];
            ids.push(...list.filter((id): id is number => typeof id === 'number' && Number.isInteger(id)));
            // The app's dedicated edge proxies reach its copies over the project network too.
            const lb = isRecord(scaling) ? scaling.lb : null;
            const edgeNodes = isRecord(lb) && lb.driver === EdgeProxyDriver.KEY && Array.isArray(lb.edge_nodes) ? lb.edge_nodes : [];
            ids.push(...edgeNodes.filter((id): id is number => typeof id === 'number' && Number.isInteger(id)));
            // Copies of this app only: its machine may run apps of other projects.
            ids.push(...(await AppRemote.query().where('machine_id', node.machine_id).where('service', node.name).pluck<number>('node_machine_id')));
        }
        if (ids.length === 0) return [];

        return Machine.query()
            .whereIn('id', [...new Set(ids)])
            .where('workspace_id', project.workspace_id)
            .pluck<number>('id');
    }

    /** Brings the network on one machine of the project up again, with what it offers now. Null when no job could be sent. */
    async refresh(project: Project, machine: Machine, user: User): Promise<DaemonJob | null> {
        const member = (await project.members().where('machine_id', machine.id).with('machine').first()) as ProjectMachine | null;
        if (member === null) {
            // Joining sends every member its network, this machine's too.
            await this.sync(project, user);

            return DaemonJobModel.query().where('machine_id', machine.id).where('kind', 'network').whereIn('state', ['queued', 'running']).latest().first();
        }
        member.setRelation('project', project);

        return this.send(member, user);
    }

    async spec(member: ProjectMachine): Promise<Record<string, unknown>> {
        const project = await member.related<Project>('project');
        const others = (await project
            .members()
            .whereKeyNot(member.id)
            .whereHas('machine', (query) => query.where('workspace_id', project.workspace_id))
            .with('machine')
            .get()) as ProjectMachine[];

        const peers: Record<string, unknown>[] = [];
        for (const other of others) {
            if (!filled(other.public_key)) continue;
            const endpoint = await ProjectNetwork.endpoint(other);
            const peer: Record<string, unknown> = {
                public_key: other.public_key,
                address: `${project.prefix()}.${other.host}/32`,
            };
            if (endpoint !== null) peer.endpoint = endpoint;
            peers.push(peer);
        }

        return {
            type: 'network',
            network: project.uid,
            action: 'up',
            address: `${await member.address()}/24`,
            listen_port: member.listen_port,
            peers,
            expose: await this.exposed(member),
        };
    }

    /**
     * Ports a machine keeps for itself and never offers to a project's network: the system's own
     * (below 1024), the proxy's admin API, Docker's API, and the ports ServerOS listens on.
     */
    private static readonly KEPT_PORTS = [2019, 2375, 2376, 8090, 47019];

    static offers(port: number): boolean {
        return port >= 1024 && port <= 65535 && !ProjectNetwork.KEPT_PORTS.includes(port);
    }

    private async exposed(member: ProjectMachine): Promise<{ port: number; target: string }[]> {
        const used = ((await ProjectLink.query().where('project_id', member.project_id).with('resource').get()) as ProjectLink[]).map(
            (link) => link.getRelation<ProjectNode | null>('resource'),
        );
        const { ProjectData } = await import('./ProjectData');
        const copied = (await ProjectNode.query()
            .where('project_id', member.project_id)
            .whereIn(
                'id',
                ProjectNode.query().where('project_id', member.project_id).whereNotNull('origin_id').whereNotNull('data_state').whereIn('template', [...ProjectData.COPYABLE]).select('origin_id'),
            )
            .get()) as ProjectNode[];

        const seen = new Set<number>();
        const resources: ProjectNode[] = [];
        for (const resource of [...used, ...copied]) {
            if (resource === null || resource === undefined || resource.machine_id !== member.machine_id || seen.has(resource.id)) continue;
            seen.add(resource.id);
            resources.push(resource);
        }

        const links = await this.links();
        const ports: unknown[] = [];
        for (const resource of resources) ports.push(await links.port(resource));
        // App copies here, for another machine's proxy.
        const { AppNodes } = await appNodes();
        ports.push(...(await (AppNodes as unknown as { exposedOn(projectId: number, nodeId: number): Promise<number[]> }).exposedOn(member.project_id, member.machine_id)));
        // Entry container ports for apps served by dedicated edge proxies over this project network.
        const { EdgeProxyDriver } = await import('@/server/support/Deploys/LoadBalancing/EdgeProxyDriver');
        const { AppLoadBalancing } = await import('@/server/support/Deploys/LoadBalancing/AppLoadBalancing');
        const memberMachine = await member.related<Machine>('machine');
        for (const appNode of await ProjectNode.query().where('project_id', member.project_id).where('machine_id', member.machine_id).where('kind', 'app').get()) {
            const settings = memberMachine.app_settings;
            const app = isRecord(settings) ? settings[appNode.name] : null;
            const scaling = isRecord(app) ? app.scaling : null;
            const lb = isRecord(scaling) ? scaling.lb : null;
            if (isRecord(lb) && lb.driver === EdgeProxyDriver.KEY) ports.push(...(await AppLoadBalancing.entryPorts(memberMachine, appNode.name)));
        }

        const unique: number[] = [];
        for (const port of ports) {
            if (typeof port !== 'number' || !Number.isInteger(port) || !ProjectNetwork.offers(port) || unique.includes(port)) continue;
            unique.push(port);
        }

        return unique.map((port) => ({ port, target: `127.0.0.1:${port}` }));
    }

    private async member(project: Project, machineId: number): Promise<ProjectMachine> {
        const existing = (await project.members().where('machine_id', machineId).first()) as ProjectMachine | null;
        if (existing !== null) return existing;

        const hosts = (await project.members().pluck<number>('host')).map(Number);
        let host = 2;
        while (hosts.includes(host)) host++;
        if (host > 254) throw new RuntimeException('A project can have up to 253 machines.');

        const ports = (await ProjectMachine.query().where('machine_id', machineId).pluck<number>('listen_port')).map(Number);
        let port = ProjectMachine.FIRST_PORT;
        while (ports.includes(port)) port++;

        const member = new ProjectMachine();
        await member
            .forceFill({
                project_id: project.id,
                machine_id: machineId,
                host,
                listen_port: port,
                state: 'pending',
            })
            .save();

        return member;
    }

    private async send(member: ProjectMachine, user: User): Promise<DaemonJob | null> {
        const machine = await member.related<Machine>('machine');
        const project = await member.related<Project>('project');
        if (machine.workspace_id !== project.workspace_id) return null;
        if ((await this.queue.unavailable(machine)) !== null) {
            await member.forceFill({ state: member.public_key === null ? 'offline' : member.state }).save();

            return null;
        }

        try {
            return await this.queue.queue(machine, user, 'network', await this.spec(member), null, 300);
        } catch (e) {
            if (!(e instanceof RuntimeException)) throw e;
            await member.forceFill({ state: 'failed', error: mbSubstr(e.message, 0, 500) }).save();

            return null;
        }
    }

    async release(machine: Machine, network: string, user: User): Promise<void> {
        if ((await this.queue.unavailable(machine)) !== null) return;

        try {
            await this.queue.queue(machine, user, 'network', { type: 'network', network, action: 'down' }, null, 120);
        } catch (e) {
            if (!(e instanceof RuntimeException)) throw e;
            report(e);
        }
    }

    private async leave(member: ProjectMachine, user: User, project: Project): Promise<void> {
        await this.release(await member.related<Machine>('machine'), project.uid, user);
        await member.delete();
    }

    private static async endpoint(member: ProjectMachine): Promise<string | null> {
        const machine = await member.related<Machine>('machine');
        const address = String(machine.ip_address ?? '');
        if (!filterIp(address) || ['127.0.0.1', '::1'].includes(address)) return null;

        return `${address.includes(':') ? `[${address}]` : address}:${member.listen_port}`;
    }

    static isUp(project: Project, machine: Machine): Promise<boolean> {
        return project.members().where('machine_id', machine.id).where('state', 'up').exists();
    }
}
