/**
 * Keeps the services a workspace imported from Railway up to date. `integrations:railway`
 * queues SyncRailwayServices for each account every five minutes, and each sync reads:
 *
 *   - each service's state, deployment, source, domains, region and replicas, and its
 *     project's, environment's and own name when they changed in Railway: one request per
 *     project (RailwayInventory.detail(), so a project with an environment the token can't
 *     open is read an environment at a time);
 *   - each service's newest CPU, memory, disk and network over the last ten minutes, and its
 *     volumes: one RailwayServiceMetrics per environment;
 *   - when the last read is 55 minutes old, or a service was imported since, what each
 *     service has cost this billing period and each Railway workspace's totals (kept in
 *     `integrations.settings.railway`): three requests per Railway workspace (RailwayCost),
 *     plus RailwayTokenContext when a service doesn't say which workspace it's in.
 *
 * At most IN_FLIGHT requests run at once. A service, environment or project Railway doesn't
 * have any more stays, as unknown, with a sync error; one that fails gives its services the
 * error and the rest go on. A rate limit stops the sync, keeps what the services had, and
 * says so in the settings. A token Railway turns down for everything is checked the way
 * Check again checks it (RailwayToken), and the account is marked failing when that fails too.
 *
 * A row written after the sync read it (an action marking it pending, a refresh) keeps its
 * `details`; only its metrics and cost are saved (store()). A change from the panel reads its
 * one row again a little later (refresh(), RefreshRailwayService) instead of waiting for this.
 *
 *   await RailwaySync.make().sync(integration);
 *   RailwaySync.settingsOf(integration).costs['ws-1'].estimate   // 41.2
 */
import { now, nowMs } from '@/server/laravel/clock';
import { app } from '@/server/laravel/container';
import { __ } from '@/server/laravel/translator';
import { Integration } from '@/server/models/Integration';
import { RailwayService } from '@/server/models/RailwayService';
import type { Workspace } from '@/server/models/Workspace';
import { isRow, type Row, row, rows } from '../cloud';
import { IntegrationFailed } from '../IntegrationFailed';
import { mbSubstr } from '../php';
import { RailwayClient } from './RailwayClient';
import { RailwayCost, type RailwayPeriod, type RailwayWorkspaceUsage } from './RailwayCost';
import { type InventoryDeployment, type InventoryProject, type InventoryRunning, RailwayInventory } from './RailwayInventory';
import { RailwayMetrics } from './RailwayMetrics';
import { RailwayPrices } from './RailwayPrices';
import { RailwayServiceMetrics, RailwayTokenContext } from './RailwayQueries';
import type { RailwayServiceStatus } from './RailwayStatus';
import { RailwayToken } from './RailwayToken';

export interface RailwayVolume {
    mountPath: string;
    sizeMb: number | null;
    usedMb: number | null;
}

/** `railway_services.details`. */
export interface RailwayDetails {
    /** From the latest deployment and the one running now (RailwayStatus.ofService()). */
    status: RailwayServiceStatus;
    /** The newest deployment made. */
    deployment: InventoryDeployment | null;
    /** The deployment running now, which a newer one that failed or was cancelled doesn't replace. */
    running: InventoryRunning | null;
    source: { image: string | null; repo: string | null } | null;
    domains: string[];
    region: string | null;
    replicas: number | null;
    /** The service in Railway's dashboard (the key the import writes too). */
    dashboard: string;
    volumes: RailwayVolume[];
}

/** `railway_services.cost`. */
export interface RailwayServiceCost {
    /** Dollars this billing period at Railway's prices, or null when its usage couldn't be told apart from another imported service's. */
    amount: number | null;
    at: string;
    period: RailwayPeriod | null;
}

/** One Railway workspace in `integrations.settings.railway.costs`. */
export interface RailwayWorkspaceCost {
    name: string | null;
    /** Dollars billed so far this period, or null when the token can't read the bill. */
    current: number | null;
    /** Dollars of usage so far at Railway's prices, every project's (deleted ones too). */
    usage: number | null;
    /** Dollars of usage Railway expects by the end of the period, every project's. */
    estimate: number | null;
    /** The estimate of each project with imported services. */
    projects: Record<string, number>;
    period: RailwayPeriod | null;
    /** When it was last read, or tried. */
    at: string;
    error: string | null;
}

/** `integrations.settings.railway`. */
export interface RailwaySettings {
    costs: Record<string, RailwayWorkspaceCost>;
    /** When costs were last read. */
    costsAt: string | null;
    /** When a sync last went all the way through. */
    syncedAt: string | null;
    /** Why the last sync stopped, or null. */
    error: string | null;
}

/** One sync's state. Each step's changes join `changes` only once the step is done. */
interface Pass {
    integration: Integration;
    client: RailwayClient;
    services: RailwayService[];
    /** Attributes to save, by row id. */
    changes: Map<number, Row>;
    /** Rows whose service Railway described this time. */
    read: Set<number>;
    /** Rows in an environment Railway wouldn't open for the token. */
    refused: Set<number>;
    costs: Record<string, RailwayWorkspaceCost> | null;
    costsAt: string | null;
}

export class RailwaySync {
    static readonly KEY = 'App\\Support\\Integrations\\Railway\\RailwaySync';

    /** Requests running at once. */
    static readonly IN_FLIGHT = 4;

    /** Minutes of metrics read for the newest values, and the seconds between samples. */
    static readonly METRICS_MINUTES = 10;

    static readonly METRICS_SAMPLE = 60;

    /** Minutes before costs are read again. */
    static readonly COSTS_EVERY = 55;

    static make(): RailwaySync {
        return app.bound(RailwaySync.KEY) ? app.make<RailwaySync>(RailwaySync.KEY) : new RailwaySync();
    }

    /** `integrations.settings.railway`, with its defaults. */
    static settingsOf(integration: Integration): RailwaySettings {
        const railway = row(integration.setting('railway'));

        return {
            costs: isRow(railway.costs) ? (railway.costs as Record<string, RailwayWorkspaceCost>) : {},
            costsAt: typeof railway.costsAt === 'string' ? railway.costsAt : null,
            syncedAt: typeof railway.syncedAt === 'string' ? railway.syncedAt : null,
            error: typeof railway.error === 'string' ? railway.error : null,
        };
    }

    /** One sync of the account's imported services. Nothing happens for an account that's failing or a workspace that isn't active. */
    async sync(integration: Integration): Promise<void> {
        if (integration.status === Integration.FAILING) return;
        const services = await RailwayService.query().where('integration_id', integration.id).orderBy('id').get();
        if (services.length === 0) return;
        const workspace = await integration.related<Workspace | null>('workspace');
        if (workspace === null || !workspace.isActive()) return;

        const pass = RailwaySync.pass(integration, services);
        let error: string | null = null;
        try {
            await this.run(pass);
        } catch (e) {
            if (!(e instanceof IntegrationFailed)) throw e;
            error = e.message;
        }

        await this.save(pass, error);
    }

    /**
     * One imported service read again a little after a change from the panel
     * (RefreshRailwayService): its project for its environment, and that environment's newest
     * metrics and volumes, two requests. Saved as a sync saves it (store()). A failure leaves
     * the row for the next sync.
     */
    async refresh(row: RailwayService): Promise<void> {
        const integration = await Integration.query().find(row.integration_id);
        if (integration === null || integration.status === Integration.FAILING) return;
        const workspace = await integration.related<Workspace | null>('workspace');
        if (workspace === null || !workspace.isActive()) return;

        const pass = RailwaySync.pass(integration, [row]);
        try {
            await this.details(pass);
            await this.metrics(pass);
        } catch (e) {
            if (!(e instanceof IntegrationFailed)) throw e;
        }
        const changes = pass.changes.get(row.id);
        if (changes !== undefined) await RailwaySync.store(row, changes);
    }

    private static pass(integration: Integration, services: RailwayService[]): Pass {
        return {
            integration,
            client: new RailwayClient(integration.credential('token')),
            services,
            changes: new Map(),
            read: new Set(),
            refused: new Set(),
            costs: null,
            costsAt: null,
        };
    }

    /**
     * Saves what a read learned about a row (`loaded`, as it was when the read began). A row
     * written since (an action marked it pending, a refresh) keeps its `details`, and only the
     * rest is saved; a row deleted since is left alone.
     */
    private static async store(loaded: RailwayService, changes: Row): Promise<void> {
        if (Object.keys(changes).length === 0) return;
        const current = await RailwayService.query().find(loaded.id);
        if (current === null) return;
        const moved =
            (current.updated_at?.getTime() ?? null) !== (loaded.updated_at?.getTime() ?? null) || JSON.stringify(current.details ?? null) !== JSON.stringify(loaded.details ?? null);
        const { details, ...rest } = changes;
        const kept = moved || details === undefined ? rest : { ...rest, details };
        if (Object.keys(kept).length > 0) await current.forceFill(kept).save();
    }

    private async run(pass: Pass): Promise<void> {
        let checked = false;
        const check = async (): Promise<void> => {
            checked = true;
            await this.check(pass.integration);
        };

        try {
            await this.details(pass);
            if (pass.refused.size === pass.services.length) await check();
            await this.metrics(pass);
            if (this.costsDue(pass)) await this.costs(pass);
        } catch (e) {
            if (!checked && e instanceof IntegrationFailed && e.refusedCredentials()) await check();
            throw e;
        }
    }

    /** Check again's check (RailwayToken). @throws IntegrationFailed what it failed with */
    private async check(integration: Integration): Promise<void> {
        await RailwayToken.check(integration);
    }

    /** Each project's services: their state and names. */
    private async details(pass: Pass): Promise<void> {
        const staged = new Map<number, Row>();
        await pool([...groupBy(pass.services, (service) => service.project_id).values()], RailwaySync.IN_FLIGHT, async (list) => {
            const first = list[0];
            let project: InventoryProject | null;
            try {
                project = await RailwayInventory.make().detail(
                    pass.integration,
                    { id: first.project_id, name: first.project_name, workspace: { id: first.railway_workspace_id ?? '', name: '' } },
                    [...new Set(list.map((service) => service.environment_id))],
                );
            } catch (e) {
                if (!(e instanceof IntegrationFailed) || stops(e)) throw e;
                for (const service of list) staged.set(service.id, { sync_error: e.message });
                return;
            }
            for (const service of list) staged.set(service.id, this.described(pass, service, project));
        });
        merge(pass.changes, staged);
    }

    /** A row's changes from its project as Railway described it (null when the project is gone). */
    private described(pass: Pass, service: RailwayService, project: InventoryProject | null): Row {
        const environment = project?.environments.find((candidate) => candidate.id === service.environment_id);
        if (environment !== undefined && !environment.canAccess) {
            pass.refused.add(service.id);

            return { sync_error: __('Railway says this token can’t reach that. Use an account token, or a workspace token that can see it.') };
        }
        const found = environment?.services.find((candidate) => candidate.serviceId === service.service_id);
        if (project === null || environment === undefined || found === undefined) {
            // Past what one read takes, it may still be there.
            if (project?.more === true) return {};

            return { details: { ...(service.details ?? {}), status: 'unknown' }, sync_error: __('Railway doesn’t have this service any more.'), synced_at: now() };
        }

        pass.read.add(service.id);
        const was = service.details ?? {};
        const details: RailwayDetails = {
            status: found.status,
            deployment: found.deployment,
            running: found.running,
            source: found.source,
            domains: found.domains,
            region: found.region,
            replicas: found.replicas,
            dashboard: found.url,
            volumes: Array.isArray(was.volumes) ? (was.volumes as RailwayVolume[]) : [],
        };
        const changes: Row = { details, sync_error: null, synced_at: now() };
        const name = (value: string): string => mbSubstr(value, 0, 255);
        if (project.name !== '' && name(project.name) !== service.project_name) changes.project_name = name(project.name);
        if (environment.name !== '' && name(environment.name) !== service.environment_name) changes.environment_name = name(environment.name);
        if (found.name !== '' && found.name !== found.serviceId && name(found.name) !== service.service_name) changes.service_name = name(found.name);

        return changes;
    }

    /** The newest metrics and the volumes of each service Railway described, an environment at a time. */
    private async metrics(pass: Pass): Promise<void> {
        const staged = new Map<number, Row>();
        const end = now();
        const environments = groupBy(
            pass.services.filter((service) => pass.read.has(service.id)),
            (service) => service.project_id + '\n' + service.environment_id,
        );
        await pool([...environments.values()], RailwaySync.IN_FLIGHT, async (list) => {
            let data: Row;
            try {
                data = await pass.client.query(RailwayServiceMetrics, {
                    projectId: list[0].project_id,
                    environmentId: list[0].environment_id,
                    startDate: end.subMinutes(RailwaySync.METRICS_MINUTES).toIso8601ZuluString(),
                    endDate: end.toIso8601ZuluString(),
                    sampleRateSeconds: RailwaySync.METRICS_SAMPLE,
                    volumes: true,
                });
            } catch (e) {
                if (!(e instanceof IntegrationFailed) || stops(e)) throw e;
                for (const service of list) staged.set(service.id, { sync_error: e.message });
                return;
            }
            const results = rows(data.metrics);
            const volumes = isRow(data.environment) ? nodes(row(data.environment.volumeInstances)) : null;
            for (const service of list) {
                const changes: Row = { metrics: RailwayMetrics.latest(results, service.service_id) };
                if (volumes !== null) {
                    changes.details = {
                        ...row(pass.changes.get(service.id)?.details),
                        volumes: volumes
                            .filter((volume) => volume.serviceId === service.service_id)
                            .map((volume): RailwayVolume => ({ mountPath: String(volume.mountPath ?? ''), sizeMb: megabytes(volume.sizeMB), usedMb: megabytes(volume.currentSizeMB) })),
                    };
                }
                staged.set(service.id, changes);
            }
        });
        merge(pass.changes, staged);
    }

    /** Whether costs are read this time: never read, read COSTS_EVERY minutes ago, or a service was imported since. */
    private costsDue(pass: Pass): boolean {
        const at = Date.parse(RailwaySync.settingsOf(pass.integration).costsAt ?? '');
        if (!Number.isFinite(at) || nowMs() - at >= RailwaySync.COSTS_EVERY * 60_000) return true;

        return pass.services.some((service) => service.cost === null && (service.created_at === null || service.created_at.getTime() >= at));
    }

    /** What each service has cost, and each Railway workspace's totals. */
    private async costs(pass: Pass): Promise<void> {
        const staged = new Map<number, Row>();
        const at = now().toIso8601String();
        const was = RailwaySync.settingsOf(pass.integration).costs;
        const groups = groupBy(pass.services, (service) => service.railway_workspace_id ?? '');
        const names = new Map<string, string | null>([...groups.keys()].map((id) => [id, id === '' ? null : was[id]?.name || null]));

        // The token's workspaces, for the names not known yet. A service that doesn't say which
        // Railway workspace it's in is in the token's only one.
        if ([...names.values()].includes(null)) {
            const unknown = groups.get('') ?? [];
            groups.delete('');
            try {
                const workspaces = rows(row((await pass.client.query(RailwayTokenContext)).apiToken).workspaces).filter((workspace) => typeof workspace.id === 'string' && workspace.id !== '');
                for (const workspace of workspaces) names.set(String(workspace.id), typeof workspace.name === 'string' && workspace.name !== '' ? workspace.name : null);
                if (workspaces.length === 1 && unknown.length > 0) groups.set(String(workspaces[0].id), [...(groups.get(String(workspaces[0].id)) ?? []), ...unknown]);
            } catch (e) {
                if (!(e instanceof IntegrationFailed) || stops(e)) throw e;
            }
        }

        const costs: Record<string, RailwayWorkspaceCost> = {};
        await pool([...groups], RailwaySync.IN_FLIGHT, async ([workspaceId, list]) => {
            const previous = was[workspaceId] ?? null;
            const name = names.get(workspaceId) ?? null;
            let read: RailwayWorkspaceUsage;
            try {
                read = await RailwayCost.read(pass.client, workspaceId);
            } catch (e) {
                if (!(e instanceof IntegrationFailed) || stops(e)) throw e;
                costs[workspaceId] = {
                    name,
                    current: previous?.current ?? null,
                    usage: previous?.usage ?? null,
                    estimate: previous?.estimate ?? null,
                    projects: previous?.projects ?? {},
                    period: previous?.period ?? null,
                    at,
                    error: e.message,
                };
                return;
            }

            const projects = new Set(list.map((service) => service.project_id));
            costs[workspaceId] = {
                name,
                current: read.current,
                usage: RailwayCost.total(read.usage),
                estimate: read.estimates === null ? null : RailwayPrices.round(Object.values(read.estimates).reduce((sum, dollars) => sum + dollars, 0)),
                projects: Object.fromEntries(Object.entries(read.estimates ?? {}).filter(([projectId]) => projects.has(projectId))),
                period: read.period,
                at,
                error: null,
            };
            const amounts = RailwayCost.perService(
                read.usage,
                list.map((service) => ({ key: service.id, projectId: service.project_id, environmentId: service.environment_id, serviceId: service.service_id })),
            );
            for (const service of list) staged.set(service.id, { cost: { amount: amounts.get(service.id) ?? null, at, period: read.period } satisfies RailwayServiceCost });
        });

        merge(pass.changes, staged);
        pass.costs = costs;
        pass.costsAt = at;
    }

    /**
     * Saves what the steps that finished learned (store()), unless the account is failing now,
     * and how the sync went. An account disconnected meanwhile is left alone.
     */
    private async save(pass: Pass, error: string | null): Promise<void> {
        if (pass.integration.status !== Integration.FAILING) {
            for (const service of pass.services) {
                const changes = pass.changes.get(service.id);
                if (changes !== undefined) await RailwaySync.store(service, changes);
            }
        }

        const integration = await Integration.query().find(pass.integration.id);
        if (integration === null) return;
        const was = RailwaySync.settingsOf(integration);
        const railway: RailwaySettings = {
            costs: pass.costs ?? was.costs,
            costsAt: pass.costsAt ?? was.costsAt,
            syncedAt: error === null ? now().toIso8601String() : was.syncedAt,
            error,
        };
        await integration.forceFill({ settings: { ...(integration.settings ?? {}), railway } }).save();
    }
}

/** Errors that stop the whole sync rather than one project's or environment's part. */
const stops = (e: IntegrationFailed): boolean => e.reason === IntegrationFailed.RATE_LIMITED || e.refusedCredentials();

/** The connection's nodes, from `edges { node }`. */
const nodes = (connection: Row): Row[] => rows(connection.edges).flatMap((edge) => (isRow(edge.node) ? [edge.node] : []));

const megabytes = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);

function groupBy<T>(items: T[], key: (item: T) => string): Map<string, T[]> {
    const groups = new Map<string, T[]>();
    for (const item of items) groups.set(key(item), [...(groups.get(key(item)) ?? []), item]);

    return groups;
}

function merge(into: Map<number, Row>, staged: Map<number, Row>): void {
    for (const [id, changes] of staged) into.set(id, { ...into.get(id), ...changes });
}

/** work() over every item, at most `size` at once. After a failure no new item starts; the first failure is thrown once the running ones are done. */
async function pool<T>(items: T[], size: number, work: (item: T) => Promise<void>): Promise<void> {
    let next = 0;
    let failure: { error: unknown } | null = null;
    const worker = async (): Promise<void> => {
        while (failure === null && next < items.length) {
            const item = items[next++];
            try {
                await work(item);
            } catch (e) {
                failure ??= { error: e };
            }
        }
    };
    await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker));
    if (failure !== null) throw (failure as { error: unknown }).error;
}
