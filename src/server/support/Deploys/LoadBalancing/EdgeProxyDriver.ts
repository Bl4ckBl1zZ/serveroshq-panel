/**
 * App\Support\Deploys\LoadBalancing\EdgeProxyDriver: dedicated or elected ServerOS edge machines.
 * Each chosen project machine serves the app's domains with its own reverse proxy (Caddy, nginx,
 * Apache or Traefik) and sends requests over the project's WireGuard network to every copy of
 * the app, the entry machine's included. Site traffic logs keep working with no extra software.
 */
import { now } from '@/server/laravel/clock';
import { AppLoadBalancer } from '@/server/models/AppLoadBalancer';
import { DaemonJob } from '@/server/models/DaemonJob';
import { Machine } from '@/server/models/Machine';
import { ProjectMachine } from '@/server/models/ProjectMachine';
import type { User } from '@/server/models/User';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { AppNodes } from '@/server/support/Deploys/AppNodes';
import { SiteSwitches } from '@/server/support/Deploys/SiteSwitches';
import { ProjectNetwork } from '@/server/support/Projects/ProjectNetwork';
import { AppLoadBalancing } from './AppLoadBalancing';
import { specDomains } from './ExternalLoadBalancerDriver';
import { type Bag, intList, isRecord, ownerOf, t } from './helpers';
import { type DriverAvailability, LoadBalancerDriver } from './LoadBalancerDriver';
import type { LoadBalancerOrigin } from './LoadBalancerOrigin';
import { LoadBalancerSyncResult } from './LoadBalancerSyncResult';

export class EdgeProxyDriver extends LoadBalancerDriver {
    static readonly phpClass = 'App\\Support\\Deploys\\LoadBalancing\\EdgeProxyDriver';
    static readonly KEY = 'edge_proxy';

    constructor(
        private readonly injectedQueue: DaemonJobQueue | null = null,
        private readonly injectedNetwork: ProjectNetwork | null = null,
    ) {
        super();
    }

    private get queue(): DaemonJobQueue {
        return this.injectedQueue ?? DaemonJobQueue.make();
    }

    private get network(): ProjectNetwork {
        return this.injectedNetwork ?? ProjectNetwork.make();
    }

    key(): string {
        return EdgeProxyDriver.KEY;
    }

    name(): string {
        return t('Dedicated edge proxies');
    }

    description(): string {
        return t('Serve the app’s domains from chosen project machines’ existing reverse proxies, routing to all copies over the private network.');
    }

    async available(entry: Machine, app: string): Promise<DriverAvailability> {
        const project = await AppNodes.project(entry, app);
        if (project === null) {
            return {
                usable: false,
                reason: t('Add :app to a project with a private network to pick dedicated edge proxy machines.', { app }),
                details: { candidates: [] },
            };
        }

        const list = (await AppNodes.candidates(entry, app)).map((node) => ({
            id: node.id,
            name: node.name,
            address: node.ip_address,
            proxy: node.proxy,
            usable: node.isReporting() && node.proxy !== 'none' && DaemonJobQueue.canRunMultiEntry(node),
            reason: this.unusableReason(node),
        }));
        const anyUsable = list.some((item) => item.usable);

        return {
            usable: anyUsable,
            reason: anyUsable ? null : t('No other project machine with a supported proxy and updated daemon is ready to act as an edge proxy.'),
            details: { candidates: list },
        };
    }

    async sync(lb: AppLoadBalancer, entry: Machine, app: string, origins: LoadBalancerOrigin[], user: User | null = null): Promise<LoadBalancerSyncResult> {
        const config: Bag = lb.config ?? {};
        const edgeIds = intList(config.edge_nodes);
        const failed = (error: string) => new LoadBalancerSyncResult({ state: AppLoadBalancer.FAILED, mode: EdgeProxyDriver.KEY, error, config });
        if (edgeIds.length === 0) return failed(t('Pick at least one project machine to act as an edge proxy.'));

        const project = await AppNodes.project(entry, app);
        if (project === null) return failed(t(':app must belong to a project to use dedicated edge proxies.', { app }));

        const { spec, domains } = await specDomains(entry, app);
        if (domains.length === 0) return failed(t(':app has no domain to serve on edge proxies.', { app }));

        const actor = user ?? (await ownerOf(entry));
        if (actor === null) return failed(t('No workspace owner is available to send edge proxy updates.'));

        await this.network.sync(project, actor);

        const memberIds = (await ProjectMachine.query().where('project_id', project.id).pluck('machine_id')).map((v) => Math.trunc(Number(v)));
        const edges = new Map((await Machine.query().where('workspace_id', entry.workspace_id).whereIn('id', edgeIds).get()).map((m) => [m.id, m]));

        const previousEdgeIds = intList(config.synced_edge_nodes);
        const removedIds = previousEdgeIds.filter((id) => !edgeIds.includes(id));
        if (removedIds.length > 0) await this.clearEdges(removedIds, entry, app, actor);
        // Edges taken off the list still route the app until their jobs land (a rollout's update,
        // the clear just sent): a version switch waits for them too (AppLoadBalancing.routing()).
        // Kept only while such a job is on its way.
        let leaving = [...new Set([...intList(config.leaving_edge_nodes), ...removedIds])].filter((id) => !edgeIds.includes(id));
        leaving =
            leaving.length === 0
                ? []
                : [
                      ...new Set(
                          (
                              await DaemonJob.query()
                                  .where('service', app)
                                  .where('kind', 'upstreams')
                                  .whereIn('machine_id', leaving)
                                  .whereIn('state', ['queued', 'running'])
                                  .where('created_at', '>=', now().subMinutes(30))
                                  .pluck('machine_id')
                          ).map((id) => Math.trunc(Number(id))),
                      ),
                  ];

        const synced: number[] = [];
        const jobs: string[] = [];
        const addresses: string[] = [];
        const errors: string[] = [];
        let upstreamsCount = 0;
        const tls = await AppLoadBalancing.originTlsPayload(lb, entry, app);
        const siteOptions = (SiteSwitches.job(app, SiteSwitches.stored(entry, app)) as Bag).options;

        for (const id of edgeIds) {
            if (id === entry.id) {
                errors.push(t(':machine is already the app’s entry machine and cannot be added as an edge proxy.', { machine: entry.name }));
                continue;
            }
            const edge = edges.get(id);
            if (edge === undefined) {
                errors.push(t('Machine #:id is no longer in this workspace.', { id }));
                continue;
            }
            if (!memberIds.includes(edge.id)) {
                errors.push(`${edge.name}: ${t('Not a member of this app’s project.')}`);
                continue;
            }
            // The edge's route is keyed by the app's name alone: it must not be anyone else's there,
            // neither an app of its own, copies of another machine's app, nor another app's edge route.
            const clash = await AppNodes.clash(edge, app, entry);
            let why: string | null;
            if (clash === 'own') why = t('Already hosts its own app named :app.', { app });
            else if (clash === 'other') why = t('Already runs copies of another machine’s app named :app.', { app });
            else why = (await EdgeProxyDriver.claimedBy(edge, entry, app)) !== null ? t('Already serves another machine’s app named :app as an edge proxy.', { app }) : null;
            if (why !== null) {
                errors.push(`${edge.name}: ${why}`);
                continue;
            }
            why = this.unusableReason(edge);
            if (why !== null) {
                errors.push(`${edge.name}: ${why}`);
                continue;
            }
            const unavailable = await this.queue.unavailable(edge, 'upstreams');
            if (unavailable !== null) {
                errors.push(`${edge.name}: ${unavailable}`);
                continue;
            }

            const remote = this.wireguardUpstreams(origins, edge.id);
            if (remote.length === 0) {
                errors.push(`${edge.name}: ${t('No healthy WireGuard container upstreams are ready yet.')}`);
                continue;
            }
            upstreamsCount = Math.max(upstreamsCount, remote.length);

            const job: Bag = {
                type: 'upstreams',
                service: app,
                edge: true,
                domains,
                remote,
                health: (isRecord(spec) ? spec.health : null) ?? null,
                options: siteOptions,
                ...tls.job,
            };

            try {
                jobs.push((await this.queue.queue(edge, actor, 'upstreams', job, app, 180, { trigger: AppNodes.TRIGGER, audit: false, secretEnv: tls.secretEnv })).id);
                synced.push(edge.id);
                if (edge.ip_address !== '') addresses.push(edge.ip_address);
            } catch (e) {
                if (!(e instanceof RuntimeException)) throw e;
                errors.push(`${edge.name}: ${e.message}`);
            }
        }

        const state = synced.length === 0 ? AppLoadBalancer.FAILED : errors.length > 0 ? AppLoadBalancer.DEGRADED : AppLoadBalancer.ACTIVE;

        return new LoadBalancerSyncResult({
            state,
            mode: EdgeProxyDriver.KEY,
            hostname: domains[0],
            address: addresses.length === 0 ? null : addresses.join(', '),
            error: errors.length === 0 ? null : errors.join(' '),
            config: { ...config, edge_nodes: edgeIds, synced_edge_nodes: synced, leaving_edge_nodes: leaving, upstreams_count: upstreamsCount },
            jobs,
        });
    }

    override async remove(lb: AppLoadBalancer, entry: Machine, app: string, user: User | null = null): Promise<void> {
        const actor = user ?? (await ownerOf(entry));
        if (actor === null) return;
        // Only edges this app's routes were sent to: ones picked but refused (the entry itself,
        // another app's machine) hold someone else's.
        const ids = intList((lb.config ?? {}).synced_edge_nodes);
        if (ids.length > 0) await this.clearEdges(ids, entry, app, actor);
    }

    override async props(lb: AppLoadBalancer, entry: Machine): Promise<Bag> {
        const config: Bag = lb.config ?? {};
        const edgeIds = intList(config.edge_nodes);
        const edges =
            edgeIds.length === 0
                ? []
                : (await Machine.query().where('workspace_id', entry.workspace_id).whereIn('id', edgeIds).orderBy('name').get()).map((m) => ({
                      id: m.id,
                      name: m.name,
                      address: m.ip_address,
                      proxy: m.proxy,
                  }));

        return { edgeNodes: edges, upstreamsCount: Math.trunc(Number(config.upstreams_count ?? 0)) || 0 };
    }

    private wireguardUpstreams(origins: LoadBalancerOrigin[], edgeMachineId: number): string[] {
        const list: string[] = [];
        for (const origin of origins) {
            if (!origin.healthy || origin.ports.length === 0) continue;
            // If this edge machine also hosts copies, route locally over loopback (validated against its ledger).
            if (origin.machineId === edgeMachineId) {
                for (const port of origin.ports) if (port > 1023) list.push(`127.0.0.1:${port}`);
                continue;
            }
            if (origin.wireguardIp === null || origin.wireguardIp === '') continue;
            for (const port of origin.ports) if (port > 1023) list.push(`${origin.wireguardIp}:${port}`);
        }

        return [...new Set(list)];
    }

    private async clearEdges(edgeIds: number[], entry: Machine, app: string, actor: User): Promise<void> {
        const edges = await Machine.query().where('workspace_id', entry.workspace_id).whereIn('id', edgeIds).get();
        for (const edge of edges) {
            if (!edge.isReporting() || !DaemonJobQueue.canRunMultiEntry(edge)) continue;
            // Checked again now: the name may be someone else's there since.
            if (edge.id === entry.id || (await AppNodes.clash(edge, app, entry)) !== null || (await EdgeProxyDriver.claimedBy(edge, entry, app)) !== null) continue;
            try {
                await this.queue.queue(edge, actor, 'upstreams', { type: 'upstreams', service: app, edge: true, domains: [], remote: [] }, app, 180, {
                    trigger: AppNodes.TRIGGER,
                    audit: false,
                });
            } catch (e) {
                // Offline or unavailable edge machine; cleared next sync.
                if (!(e instanceof RuntimeException)) throw e;
            }
        }
    }

    /** Another machine's app of this name whose edge route is on `edge`, if any. */
    static async claimedBy(edge: Machine, entry: Machine, app: string): Promise<AppLoadBalancer | null> {
        const others = await AppLoadBalancer.query()
            .where('service', app)
            .where('driver', EdgeProxyDriver.KEY)
            .where((query) => query.whereNull('machine_id').orWhere('machine_id', '!=', entry.id))
            .get();

        return others.find((other) => intList((other.config ?? {}).synced_edge_nodes).includes(edge.id)) ?? null;
    }

    private unusableReason(node: Machine): string | null {
        if (!node.isReporting()) return t(':machine isn’t reporting right now.', { machine: node.name });
        if (node.proxy === 'none') return t(':machine has no ServerOS reverse proxy enabled.', { machine: node.name });
        if (!DaemonJobQueue.canRunMultiEntry(node)) {
            return t(':machine’s daemon is too old to act as a multi-entry edge proxy. Update it with “sudo serverosd update”.', { machine: node.name });
        }

        return null;
    }
}
