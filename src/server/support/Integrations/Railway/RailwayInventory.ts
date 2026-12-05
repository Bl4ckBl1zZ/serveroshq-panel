/**
 * Every project and service a Railway account's token can see, for its account page.
 * Kept for two minutes as plain arrays, so opening the page again doesn't spend Railway's
 * hourly request allowance (100 on Free, 1,000 on Hobby). A read is one request for the
 * workspaces, one per page of 50 projects in each workspace (at most PAGES), and one per
 * project, with at most IN_FLIGHT requests running at once.
 *
 * A project with an environment the token can't open is read one environment at a time
 * (see RailwayQueries), and the restricted ones are listed without services.
 *
 *   const inventory = await RailwayInventory.make().list(integration);
 *   inventory.projects[0].environments[0].services[0].status   // 'up'
 */
import { Cache } from '@/server/laravel/cache';
import { now } from '@/server/laravel/clock';
import { app } from '@/server/laravel/container';
import type { Integration } from '@/server/models/Integration';
import { isRow, rawurlencode, type Row, rows } from '../cloud';
import { IntegrationFailed } from '../IntegrationFailed';
import { RailwayClient } from './RailwayClient';
import { RailwayEnvironmentDetail, RailwayProjectDetail, RailwayProjects, RailwayTokenContext } from './RailwayQueries';
import { type RailwayServiceStatus, RailwayStatus } from './RailwayStatus';

export interface InventoryWorkspace {
    id: string;
    name: string;
}

export interface InventoryDeployment {
    id: string;
    status: string;
    createdAt: string;
    stopped: boolean;
    canRedeploy: boolean;
    canRollback: boolean;
}

export interface InventoryService {
    serviceId: string;
    environmentId: string;
    projectId: string;
    name: string;
    status: RailwayServiceStatus;
    deployment: InventoryDeployment | null;
    source: { image: string | null; repo: string | null } | null;
    domains: string[];
    region: string | null;
    replicas: number | null;
    url: string;
}

export interface InventoryEnvironment {
    id: string;
    name: string;
    ephemeral: boolean;
    canAccess: boolean;
    services: InventoryService[];
}

export interface InventoryProject {
    id: string;
    name: string;
    url: string;
    workspace: InventoryWorkspace;
    environments: InventoryEnvironment[];
    /** Railway had more environments or services than one read takes. */
    more: boolean;
}

export interface Inventory {
    workspaces: InventoryWorkspace[];
    projects: InventoryProject[];
    /** Something was cut short: a workspace with more projects than PAGES pages, or a project with `more`. */
    more: boolean;
    fetchedAt: string;
}

interface ListedProject {
    id: string;
    name: string;
    workspace: InventoryWorkspace;
    environments: Omit<InventoryEnvironment, 'services'>[];
    more: boolean;
}

export class RailwayInventory {
    static readonly KEY = 'App\\Support\\Integrations\\Railway\\RailwayInventory';

    /** Seconds a read is kept. */
    static readonly TTL = 120;

    /** Pages of 50 projects read per workspace. */
    static readonly PAGES = 4;

    /** Requests running at once. */
    static readonly IN_FLIGHT = 4;

    static make(): RailwayInventory {
        return app.bound(RailwayInventory.KEY) ? app.make<RailwayInventory>(RailwayInventory.KEY) : new RailwayInventory();
    }

    static cacheKey(integration: Integration): string {
        return `integrations:${integration.id}:railway-inventory`;
    }

    static projectUrl(projectId: string): string {
        return 'https://railway.com/project/' + rawurlencode(projectId);
    }

    static serviceUrl(projectId: string, serviceId: string, environmentId: string): string {
        return RailwayInventory.projectUrl(projectId) + '/service/' + rawurlencode(serviceId) + '?environmentId=' + rawurlencode(environmentId);
    }

    /** The account's projects and services, from the cache unless `fresh`. @throws IntegrationFailed */
    async list(integration: Integration, fresh = false): Promise<Inventory> {
        if (fresh) await this.forget(integration);

        return Cache.remember<Inventory>(RailwayInventory.cacheKey(integration), RailwayInventory.TTL, () => this.read(new RailwayClient(integration.credential('token'))));
    }

    async forget(integration: Integration): Promise<void> {
        await Cache.forget(RailwayInventory.cacheKey(integration));
    }

    /**
     * One project, read as list() reads each (in one request, or an environment at a time when
     * one is restricted), for the sync of imported services (RailwaySync). `environmentIds` are
     * the ones read on that fallback, and come back without names there. Null when the project
     * is gone. @throws IntegrationFailed
     */
    async detail(client: RailwayClient, project: { id: string; name: string; workspace: InventoryWorkspace }, environmentIds: string[]): Promise<InventoryProject | null> {
        return this.project(client, { ...project, environments: environmentIds.map((id) => ({ id, name: '', ephemeral: false, canAccess: true })), more: false });
    }

    private async read(client: RailwayClient): Promise<Inventory> {
        const context = await client.query(RailwayTokenContext);
        const workspaces = rows(row(context.apiToken).workspaces)
            .map((workspace) => ({ id: text(workspace.id), name: text(workspace.name) }))
            .filter((workspace) => workspace.id !== '');

        const listed = await pooled(workspaces, RailwayInventory.IN_FLIGHT, (workspace) => this.projects(client, workspace));
        const projects = (await pooled(
            listed.flatMap((pages) => pages.projects.sort(byName)),
            RailwayInventory.IN_FLIGHT,
            (project) => this.project(client, project),
        )).filter((project): project is InventoryProject => project !== null);

        return {
            workspaces,
            projects,
            more: listed.some((pages) => pages.more) || projects.some((project) => project.more),
            fetchedAt: now().toIso8601String(),
        };
    }

    /** A workspace's projects with their environments, PAGES pages at most. */
    private async projects(client: RailwayClient, workspace: InventoryWorkspace): Promise<{ projects: ListedProject[]; more: boolean }> {
        const projects: ListedProject[] = [];
        let after: string | null = null;
        for (let page = 0; page < RailwayInventory.PAGES; page++) {
            const connection = row((await client.query(RailwayProjects, { workspaceId: workspace.id, after })).projects);
            for (const node of nodes(connection)) {
                const environments = row(node.environments);
                projects.push({
                    id: text(node.id),
                    name: text(node.name),
                    workspace,
                    environments: nodes(environments).map((environment) => ({
                        id: text(environment.id),
                        name: text(environment.name),
                        ephemeral: environment.isEphemeral === true,
                        canAccess: environment.canAccess !== false,
                    })),
                    more: hasNextPage(environments),
                });
            }
            const info = row(connection.pageInfo);
            if (info.hasNextPage !== true || typeof info.endCursor !== 'string') return { projects, more: false };
            after = info.endCursor;
        }

        return { projects, more: true };
    }

    /** One project with its services: in one request, or one per environment when one is restricted. Null when it's gone. */
    private async project(client: RailwayClient, listed: ListedProject): Promise<InventoryProject | null> {
        if (listed.environments.every((environment) => environment.canAccess)) {
            try {
                return this.whole(listed, row((await client.query(RailwayProjectDetail, { projectId: listed.id })).project));
            } catch (e) {
                if (!(e instanceof IntegrationFailed)) throw e;
                if (e.reason === IntegrationFailed.NOT_FOUND) return null;
                if (e.reason !== IntegrationFailed.PERMISSION) throw e;
            }
        }

        let more = listed.more;
        const environments: InventoryEnvironment[] = [];
        for (const environment of listed.environments) {
            if (!environment.canAccess) {
                environments.push({ ...environment, services: [] });
                continue;
            }
            try {
                const node = row((await client.query(RailwayEnvironmentDetail, { projectId: listed.id, environmentId: environment.id })).environment);
                const instances = row(node.serviceInstances);
                more ||= hasNextPage(instances);
                environments.push({ ...environment, canAccess: node.canAccess !== false, services: this.services(nodes(instances), listed.id, environment.id) });
            } catch (e) {
                if (!(e instanceof IntegrationFailed)) throw e;
                if (e.reason === IntegrationFailed.NOT_FOUND) continue;
                if (e.reason !== IntegrationFailed.PERMISSION) throw e;
                environments.push({ ...environment, canAccess: false, services: [] });
            }
        }

        return { id: listed.id, name: listed.name, url: RailwayInventory.projectUrl(listed.id), workspace: listed.workspace, environments, more };
    }

    private whole(listed: ListedProject, project: Row): InventoryProject {
        const environments = row(project.environments);
        const services = row(project.services);
        const names = new Map(nodes(services).map((service) => [text(service.id), text(service.name)]));
        let more = listed.more || hasNextPage(environments) || hasNextPage(services);
        const list = nodes(environments).map((environment): InventoryEnvironment => {
            const instances = row(environment.serviceInstances);
            more ||= hasNextPage(instances);

            return {
                id: text(environment.id),
                name: text(environment.name),
                ephemeral: environment.isEphemeral === true,
                canAccess: environment.canAccess !== false,
                services: this.services(nodes(instances), listed.id, text(environment.id), names),
            };
        });

        return { id: listed.id, name: text(project.name) || listed.name, url: RailwayInventory.projectUrl(listed.id), workspace: listed.workspace, environments: list, more };
    }

    private services(instances: Row[], projectId: string, environmentId: string, names: Map<string, string> = new Map()): InventoryService[] {
        return instances
            .map((instance) => this.service(instance, projectId, environmentId, names))
            .filter((service) => service.serviceId !== '')
            .sort(byName);
    }

    private service(instance: Row, projectId: string, environmentId: string, names: Map<string, string>): InventoryService {
        const serviceId = text(instance.serviceId);
        const inEnvironment = text(instance.environmentId) || environmentId;
        const latest = isRow(instance.latestDeployment) ? instance.latestDeployment : null;
        const deployment: InventoryDeployment | null =
            latest === null
                ? null
                : {
                      id: text(latest.id),
                      status: text(latest.status),
                      createdAt: text(latest.createdAt),
                      stopped: latest.deploymentStopped === true,
                      canRedeploy: latest.canRedeploy === true,
                      canRollback: latest.canRollback === true,
                  };
        const source = isRow(instance.source) ? { image: textOrNull(instance.source.image), repo: textOrNull(instance.source.repo) } : null;
        const domains = row(instance.domains);

        return {
            serviceId,
            environmentId: inEnvironment,
            projectId,
            name: text(instance.serviceName) || names.get(serviceId) || serviceId,
            status: RailwayStatus.of(deployment),
            deployment,
            source,
            domains: [...new Set([...rows(domains.customDomains), ...rows(domains.serviceDomains)].map((domain) => text(domain.domain)).filter((domain) => domain !== ''))],
            region: textOrNull(instance.region),
            replicas: typeof instance.numReplicas === 'number' && Number.isFinite(instance.numReplicas) ? instance.numReplicas : null,
            url: RailwayInventory.serviceUrl(projectId, serviceId, inEnvironment),
        };
    }
}

const row = (value: unknown): Row => (isRow(value) ? value : {});

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

const textOrNull = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);

/** A connection's nodes, from `edges { node }`. */
const nodes = (connection: Row): Row[] => rows(connection.edges).flatMap((edge) => (isRow(edge.node) ? [edge.node] : []));

const hasNextPage = (connection: Row): boolean => row(connection.pageInfo).hasNextPage === true;

function byName(a: { name: string }, b: { name: string }): number {
    const x = a.name.toLowerCase();
    const y = b.name.toLowerCase();

    return x === y ? 0 : x < y ? -1 : 1;
}

/** work() over every item, at most `size` at once, in the items' order. Stops taking new items after a failure. */
async function pooled<T, R>(items: T[], size: number, work: (item: T) => Promise<R>): Promise<R[]> {
    const results: R[] = new Array<R>(items.length);
    let next = 0;
    let failed = false;
    const worker = async (): Promise<void> => {
        while (!failed && next < items.length) {
            const index = next++;
            try {
                results[index] = await work(items[index]);
            } catch (e) {
                failed = true;
                throw e;
            }
        }
    };
    await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker));

    return results;
}
