/**
 * A small sample of Railway's public GraphQL API (backboard.railway.com/graphql/v2), so tests
 * never call the real one. It answers by the operation's name (`query RailwayProjects`), records
 * every call, and fails the next call to an operation on demand.
 *
 * Like Railway, a token it doesn't know, or something the token can't reach, is a 200 with
 * `errors: [{ message: 'Not Authorized' }]` and `data: null`, and a project read with an
 * environment no token can open (`restricted`) is refused whole. Mutations answer `true`; only
 * the ones a later read shows change anything (limits, replicas, domains, deletes, new services).
 *
 * The sample (TOKEN reaches Acme; ACCOUNT_TOKEN reaches both and reads their bills):
 *   Acme           shop  production: web (dep-1), API (dep-2, crashed), Postgres (dep-3), cron (never deployed)
 *                        shop-pr-12 (ephemeral): web (dep-4, deploying)
 *                  Blog  production: ghost (dep-5, sleeping); staging (restricted)
 *   Side projects  Lab   production: bot (dep-6, failed)
 *
 *   const railway = FakeRailway.install();
 *   railway.deploy('svc-web', 'env-shop-prod', 'FAILED');
 *   railway.failNext('RailwayRestartDeployment', 500);
 *   expect(railway.operations()).toEqual(['RailwayDeployments', 'RailwayRestartDeployment']);
 */
import { type FakeResponse, FailedConnection, Http, type Request } from '@/server/httpClient';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

/** `restricted`: no token can open it. */
export type FakeRailwayEnvironment = { id: string; name: string; projectId: string; ephemeral: boolean; restricted: boolean };

export interface FakeRailwayInstance {
    serviceId: string;
    environmentId: string;
    region: string | null;
    replicas: number | null;
    source: { image: string | null; repo: string | null } | null;
    /** Custom domains and Railway's own (`….up.railway.app`). */
    domains: string[];
    /** Set by serviceInstanceLimitsUpdate; null is the plan's. */
    limits: { cpu?: number; memoryBytes?: number } | null;
}

export type FakeRailwayDeployment = { id: string; serviceId: string; environmentId: string; status: string; createdAt: string; stopped: boolean; canRollback: boolean; meta: Json };

export type FakeRailwayUsage = { projectId: string; environmentId: string | null; serviceId: string | null; measurement: string; value: number };

/** What Railway answers a GraphQL error with: a 200 and `data: null`. */
class Answer extends Error {}

/** A document Railway's schema rejects: a 400. */
class Invalid extends Error {}

const refused = (): Answer => new Answer('Not Authorized');

const connection = (nodes: unknown[]): Json => ({ edges: nodes.map((node) => ({ node })), pageInfo: { hasNextPage: false, endCursor: null } });

const slug = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]+/g, '-');

const RAILWAY_DOMAIN = /\.up\.railway\.app$/;

const FIELDS: Record<string, string> = {
    RailwayRestartDeployment: 'deploymentRestart',
    RailwayStopDeployment: 'deploymentStop',
    RailwayRollbackDeployment: 'deploymentRollback',
    RailwayCancelDeployment: 'deploymentCancel',
    RailwayRedeployService: 'serviceInstanceRedeploy',
    RailwayDeployLatest: 'serviceInstanceDeploy',
};

export class FakeRailway {
    /** A workspace token for Acme. */
    static readonly TOKEN = 'rw-ws-acme-0b8c6f0e-6a41-4d7e-9a7c-2f1c3d4e5f60';

    /** An account token: Acme and Side projects, an admin of both. */
    static readonly ACCOUNT_TOKEN = 'rw-account-5d2e8a1b-3c4f-4a6b-8d9e-0f1a2b3c4d5e';

    /** Railway takes a project token only in its own header, so as a Bearer token it's unknown. */
    static readonly PROJECT_TOKEN = 'rw-project-9e8d7c6b-5a49-4382-a1b0-c9d8e7f6a5b4';

    /** The billing period every workspace is in. */
    static readonly PERIOD = { start: '2026-11-20T00:00:00.000Z', end: '2026-12-20T00:00:00.000Z' };

    /** token → the workspaces it reaches. */
    tokens = new Map<string, string[]>([
        [FakeRailway.TOKEN, ['ws-acme']],
        [FakeRailway.ACCOUNT_TOKEN, ['ws-acme', 'ws-side']],
    ]);

    workspaces = new Map<string, string>([
        ['ws-acme', 'Acme'],
        ['ws-side', 'Side projects'],
    ]);

    projects = new Map<string, { id: string; name: string; workspaceId: string }>();
    environments = new Map<string, FakeRailwayEnvironment>();
    services = new Map<string, { id: string; name: string; projectId: string }>();
    /** By `environmentId:serviceId`. */
    instances = new Map<string, FakeRailwayInstance>();
    deployments = new Map<string, FakeRailwayDeployment>();

    /** By deployment id. */
    logs = new Map<string, Record<'build' | 'deploy', { timestamp: string; message: string; severity: string | null }[]>>();

    /** By `environmentId:serviceId`: each measurement's value now (CPU_USAGE in vCPUs, MEMORY_USAGE_GB, ...). */
    metrics = new Map<string, Record<string, number>>();

    volumes: { serviceId: string; environmentId: string; mountPath: string; sizeMB: number; currentSizeMB: number }[] = [];

    /** By workspace id: this billing period's usage, in Railway's units (vCPU-minutes, GB-minutes, GB). */
    usage = new Map<string, FakeRailwayUsage[]>();

    /** By workspace id: what each project is expected to use by the end of the period. */
    estimates = new Map<string, { projectId: string; measurement: string; estimatedValue: number }[]>();

    /** By workspace id: dollars billed so far. Only ACCOUNT_TOKEN reads them. */
    bills = new Map<string, number>();

    /** Projects in a page of RailwayProjects (the document asks for 50). */
    perPage = 50;

    /** Template deploys whose services finishTemplates() hasn't made yet. */
    deploying: { projectId: string; environmentId: string; config: Json }[] = [];

    calls: { operation: string; variables: Json; token: string | null }[] = [];

    /** The most requests that were waiting for an answer at once. */
    maxInFlight = 0;

    private inFlight = 0;

    private failures: Record<string, { status: number; body: Json; headers: Record<string, string> }[]> = {};

    private made = new Map<string, number>();

    static install(): FakeRailway {
        const fake = new FakeRailway().seed();
        Http.preventStrayRequests();
        Http.fake({ 'backboard.railway.com/*': (request: Request) => fake.handle(request) });

        return fake;
    }

    /** The calls' operation names, in order. */
    operations(): string[] {
        return this.calls.map((call) => call.operation);
    }

    /** Fails the next call of an operation: the status with a body like Railway's (a 429 says Retry-After: 1), or the body given. Status 0 never connects. */
    failNext(operation: string, status: number, body: Json = null, headers: Record<string, string> = {}): this {
        (this.failures[operation] ??= []).push({ status, body, headers });

        return this;
    }

    project(id: string, name: string, workspaceId: string): this {
        this.projects.set(id, { id, name, workspaceId });

        return this;
    }

    environment(id: string, projectId: string, name: string, options: { ephemeral?: boolean; restricted?: boolean } = {}): this {
        this.environments.set(id, { id, name, projectId, ephemeral: options.ephemeral ?? false, restricted: options.restricted ?? false });

        return this;
    }

    /** A service, in an environment of its project. */
    service(id: string, projectId: string, name: string, environmentId: string, instance: Partial<FakeRailwayInstance> = {}): this {
        if (!this.services.has(id)) this.services.set(id, { id, name, projectId });
        this.instances.set(environmentId + ':' + id, { serviceId: id, environmentId, region: 'us-west2', replicas: 1, source: null, domains: [], limits: null, ...instance });

        return this;
    }

    /** A deployment newer than every one before it, with a commit in its meta. Returns its id (dep-1, dep-2, ...). */
    deploy(serviceId: string, environmentId: string, status: string, overrides: Partial<FakeRailwayDeployment> = {}): string {
        const n = this.deployments.size + 1;
        const id = 'dep-' + n;
        const meta = { commitHash: n.toString(16).padStart(40, 'c'), commitMessage: `Change ${n}\n\nWith a body.` };
        this.deployments.set(id, { id, serviceId, environmentId, status, createdAt: new Date(Date.UTC(2026, 11, 1, 10, n)).toISOString(), stopped: false, canRollback: false, meta, ...overrides });

        return id;
    }

    /** The service's deployments in the environment, newest first. */
    deploymentsOf(serviceId: string, environmentId: string): FakeRailwayDeployment[] {
        return [...this.deployments.values()].filter((d) => d.serviceId === serviceId && d.environmentId === environmentId).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    }

    /** Lines of a deployment's build or runtime log, a second apart: messages, or whole lines. */
    log(deploymentId: string, kind: 'build' | 'deploy', lines: (string | { message: string; severity?: string })[]): this {
        const logs = this.logs.get(deploymentId) ?? { build: [], deploy: [] };
        for (const line of lines) {
            const timestamp = new Date(Date.UTC(2026, 11, 1, 12, 0, logs[kind].length)).toISOString();
            logs[kind].push({ timestamp, severity: 'info', ...(typeof line === 'string' ? { message: line } : line) });
        }
        this.logs.set(deploymentId, logs);

        return this;
    }

    /** `count` more projects in Acme (`Project 1`, ...), each with a running `app` in production. */
    moreProjects(count: number): this {
        for (let i = 1; i <= count; i++) {
            const id = `prj-more-${i}`;
            this.project(id, `Project ${i}`, 'ws-acme').environment(id + '-prod', id, 'production').service(id + '-app', id, 'app', id + '-prod');
            this.deploy(id + '-app', id + '-prod', 'SUCCESS');
        }

        return this;
    }

    /** Makes the services of the templates deployed so far, as Railway's workflow does a moment after templateDeployV2. Returns their ids. */
    finishTemplates(): string[] {
        return this.deploying.splice(0).flatMap(({ projectId, environmentId, config }) =>
            Object.values(config.services as Record<string, Json>).map((service) => {
                const id = this.nextId('svc-new');
                this.service(id, projectId, service.name, environmentId, { source: { image: service.source.image, repo: null } });
                this.deploy(id, environmentId, 'DEPLOYING', { meta: {} });

                return id;
            }),
        );
    }

    /**
     * Usage, in dollars at Railway's prices: Acme's web $7.50 in production and $0.60 in
     * shop-pr-12, Postgres $1.80, a deleted service $0.20 ($10.10 in all); Side's bot $1.40.
     * Acme's estimate is shop $30 and Blog $5, Side's Lab $5.
     */
    private seed(): this {
        this.project('prj-shop', 'shop', 'ws-acme').environment('env-shop-prod', 'prj-shop', 'production').environment('env-shop-pr', 'prj-shop', 'shop-pr-12', { ephemeral: true });
        this.project('prj-blog', 'Blog', 'ws-acme').environment('env-blog-prod', 'prj-blog', 'production').environment('env-blog-staging', 'prj-blog', 'staging', { restricted: true });
        this.project('prj-lab', 'Lab', 'ws-side').environment('env-lab-prod', 'prj-lab', 'production');

        const repo = (name: string) => ({ source: { image: null, repo: name } });
        const image = (name: string) => ({ source: { image: name, repo: null } });
        this.service('svc-web', 'prj-shop', 'web', 'env-shop-prod', { ...repo('acme/shop'), region: 'europe-west4', replicas: 2, domains: ['shop.example.com', 'web-production.up.railway.app'] })
            .service('svc-api', 'prj-shop', 'API', 'env-shop-prod', repo('acme/api'))
            .service('svc-db', 'prj-shop', 'Postgres', 'env-shop-prod', image('ghcr.io/railwayapp-templates/postgres-ssl:16'))
            .service('svc-cron', 'prj-shop', 'cron', 'env-shop-prod', { region: null, replicas: null })
            .service('svc-web', 'prj-shop', 'web', 'env-shop-pr', { ...repo('acme/shop'), domains: ['web-shop-pr-12.up.railway.app'] })
            .service('svc-ghost', 'prj-blog', 'ghost', 'env-blog-prod', { ...image('ghost:5'), domains: ['blog.example.com'] })
            .service('svc-bot', 'prj-lab', 'bot', 'env-lab-prod', repo('acme/bot'));
        this.deploy('svc-web', 'env-shop-prod', 'SUCCESS', { canRollback: true });
        this.deploy('svc-api', 'env-shop-prod', 'CRASHED');
        this.deploy('svc-db', 'env-shop-prod', 'SUCCESS');
        this.deploy('svc-web', 'env-shop-pr', 'DEPLOYING');
        this.deploy('svc-ghost', 'env-blog-prod', 'SLEEPING');
        this.deploy('svc-bot', 'env-lab-prod', 'FAILED');

        const limits = { CPU_LIMIT: 8, MEMORY_LIMIT_GB: 8 };
        this.metrics.set('env-shop-prod:svc-web', { ...limits, CPU_USAGE: 0.25, MEMORY_USAGE_GB: 0.5, NETWORK_RX_GB: 0.002, NETWORK_TX_GB: 0.004 });
        this.metrics.set('env-shop-prod:svc-db', { ...limits, CPU_USAGE: 0.1, MEMORY_USAGE_GB: 0.3, DISK_USAGE_GB: 0.8 });
        this.volumes.push({ serviceId: 'svc-db', environmentId: 'env-shop-prod', mountPath: '/var/lib/postgresql/data', sizeMB: 5000, currentSizeMB: 812.5 });

        const spent = (projectId: string, environmentId: string | null, serviceId: string | null, values: Record<string, number>): FakeRailwayUsage[] =>
            Object.entries(values).map(([measurement, value]) => ({ projectId, environmentId, serviceId, measurement, value }));
        this.usage.set('ws-acme', [
            ...spent('prj-shop', 'env-shop-prod', 'svc-web', { CPU_USAGE: 4320, MEMORY_USAGE_GB: 21600, NETWORK_TX_GB: 10 }),
            ...spent('prj-shop', 'env-shop-pr', 'svc-web', { CPU_USAGE: 216, MEMORY_USAGE_GB: 2160 }),
            ...spent('prj-shop', 'env-shop-prod', 'svc-db', { DISK_USAGE_GB: 432000, BACKUP_USAGE_GB: 86400 }),
            ...spent('prj-shop', 'env-shop-prod', 'svc-deleted', { CPU_USAGE: 432 }),
        ]);
        this.usage.set('ws-side', spent('prj-lab', 'env-lab-prod', 'svc-bot', { CPU_USAGE: 864, MEMORY_USAGE_GB: 4320 }));
        this.estimates.set('ws-acme', [
            { projectId: 'prj-shop', measurement: 'MEMORY_USAGE_GB', estimatedValue: 129600 },
            { projectId: 'prj-blog', measurement: 'MEMORY_USAGE_GB', estimatedValue: 21600 },
        ]);
        this.estimates.set('ws-side', [{ projectId: 'prj-lab', measurement: 'MEMORY_USAGE_GB', estimatedValue: 21600 }]);
        this.bills.set('ws-acme', 12.34).set('ws-side', 1.4);

        return this;
    }

    async handle(request: Request): Promise<FakeResponse | FailedConnection> {
        this.maxInFlight = Math.max(this.maxInFlight, ++this.inFlight);
        try {
            // Let every request sent at the same time arrive before any is answered.
            await new Promise<void>((resolve) => setImmediate(resolve));

            return this.respond(request);
        } finally {
            this.inFlight--;
        }
    }

    private respond(request: Request): FakeResponse | FailedConnection {
        const data = request.data() ?? {};
        const operation = /^\s*(?:query|mutation)\s+(\w+)/.exec(String(data.query ?? ''))?.[1] ?? 'unknown';
        const token = /^Bearer (.+)$/.exec(request.header('Authorization')[0] ?? '')?.[1] ?? null;
        const variables = data.variables ?? {};
        this.calls.push({ operation, variables, token });

        const failure = (this.failures[operation] ?? []).shift();
        if (failure !== undefined) {
            if (failure.status === 0) return new FailedConnection('cURL error 7: Failed to connect to backboard.railway.com port 443');
            const limited = failure.status === 429;
            const body = failure.body ?? { errors: [{ message: limited ? 'Rate limit exceeded' : 'Internal server error' }], data: null };

            return Http.response(body, failure.status, { ...(limited ? { 'Retry-After': '1' } : {}), ...failure.headers });
        }

        try {
            if (token === null || !this.tokens.has(token)) throw refused();

            return Http.response({ data: this.answer(operation, variables, token) });
        } catch (e) {
            if (e instanceof Invalid) return Http.response({ errors: [{ message: e.message, extensions: { code: 'GRAPHQL_VALIDATION_FAILED' } }] }, 400);
            if (!(e instanceof Answer)) throw e;

            return Http.response({ errors: [{ message: e.message, extensions: { code: 'INTERNAL_SERVER_ERROR' }, traceId: '8000000000000001' }], data: null });
        }
    }

    private answer(operation: string, v: Json, token: string): Json {
        const instance = (input: Json = v): FakeRailwayInstance => this.instanceFor(String(input.serviceId), String(input.environmentId), token);
        switch (operation) {
            case 'RailwayTokenContext':
                return { apiToken: { workspaces: this.reach(token).map((id) => ({ id, name: this.workspaces.get(id) })) } };
            case 'RailwayProjects': {
                this.workspaceFor(String(v.workspaceId), token);
                const list = [...this.projects.values()].filter((project) => project.workspaceId === v.workspaceId);
                const start = typeof v.after === 'string' ? Number(v.after.replace('cursor:', '')) + 1 : 0;
                const page = list.slice(start, start + this.perPage);
                const environments = (projectId: string) => this.environmentsOf(projectId).map((e) => ({ id: e.id, name: e.name, isEphemeral: e.ephemeral, canAccess: !e.restricted }));
                const end = start + page.length;

                return {
                    projects: {
                        edges: page.map((project, i) => ({ node: { id: project.id, name: project.name, environments: connection(environments(project.id)) }, cursor: `cursor:${start + i}` })),
                        pageInfo: { hasNextPage: end < list.length, endCursor: page.length === 0 ? null : `cursor:${end - 1}` },
                    },
                };
            }
            case 'RailwayProjectDetail': {
                const project = this.projects.get(String(v.projectId));
                if (project === undefined) throw new Answer('Project not found');
                this.workspaceFor(project.workspaceId, token);
                const environments = this.environmentsOf(project.id);
                // Every field down to the instances is non-null, so one closed environment nulls it all.
                if (environments.some((environment) => environment.restricted)) throw refused();
                const services = [...this.services.values()].filter((service) => service.projectId === project.id).map((service) => ({ id: service.id, name: service.name }));

                return { project: { id: project.id, name: project.name, services: connection(services), environments: connection(environments.map((e) => this.environmentNode(e))) } };
            }
            case 'RailwayEnvironmentDetail':
                return { environment: this.environmentNode(this.environmentFor(String(v.environmentId), token)) };
            case 'RailwayServiceMetrics': {
                const environment = this.environmentFor(String(v.environmentId), token);
                const rate = Number(v.sampleRateSeconds);
                const ts = Math.floor(Date.parse(String(v.endDate)) / 1000 / rate) * rate;
                const metrics = [...this.instances.values()]
                    .filter((i) => i.environmentId === environment.id && (v.serviceId == null || i.serviceId === v.serviceId))
                    .flatMap((i) => Object.entries(this.metrics.get(environment.id + ':' + i.serviceId) ?? {}).map(([measurement, value]) => ({ measurement, tags: { serviceId: i.serviceId }, values: [{ ts, value }] })));
                const volumes = this.volumes.filter((volume) => volume.environmentId === environment.id).map(({ environmentId: _, ...volume }) => volume);

                return { metrics, ...(v.volumes === true ? { environment: { volumeInstances: connection(volumes) } } : {}) };
            }
            case 'RailwayUsage':
                this.workspaceFor(String(v.workspaceId), token);

                return { usage: (this.usage.get(v.workspaceId) ?? []).map(({ measurement, value, ...tags }) => ({ measurement, value, tags })) };
            case 'RailwayEstimatedUsage':
                this.workspaceFor(String(v.workspaceId), token);

                return { estimatedUsage: this.estimates.get(v.workspaceId) ?? [] };
            case 'RailwayBilling':
                this.workspaceFor(String(v.workspaceId), token);
                if (token !== FakeRailway.ACCOUNT_TOKEN) throw refused();

                return { workspace: { customer: { currentUsage: this.bills.get(v.workspaceId) ?? 0, billingPeriod: FakeRailway.PERIOD } } };
            case 'RailwayDeployments':
                this.environmentFor(String(v.environmentId), token);

                return {
                    deployments: connection(
                        this.deploymentsOf(String(v.serviceId), String(v.environmentId))
                            .slice(0, 10)
                            .map((d) => ({ id: d.id, serviceId: d.serviceId, environmentId: d.environmentId, status: d.status, createdAt: d.createdAt, statusUpdatedAt: d.createdAt, canRedeploy: true, canRollback: d.canRollback, deploymentStopped: d.stopped, meta: d.meta })),
                    ),
                };
            case 'RailwayDeploymentLogs':
            case 'RailwayBuildLogs': {
                const kind = operation === 'RailwayBuildLogs' ? 'build' : 'deploy';
                const lines = this.logs.get(this.deploymentFor(String(v.deploymentId), token).id)?.[kind] ?? [];

                return { [kind === 'build' ? 'buildLogs' : 'deploymentLogs']: lines.slice(-Number(v.limit)) };
            }
            case 'RailwayLimits': {
                const limits = instance().limits;

                return { serviceInstanceLimits: { containers: { cpu: 8, memoryBytes: 8 * 1024 ** 3, ...limits } }, serviceInstanceLimitOverride: limits === null ? null : { containers: limits } };
            }
            case 'RailwayRestartDeployment':
            case 'RailwayStopDeployment':
            case 'RailwayRollbackDeployment':
            case 'RailwayCancelDeployment':
                this.deploymentFor(String(v.id), token);

                return { [FIELDS[operation]]: true };
            case 'RailwayRedeployService':
            case 'RailwayDeployLatest':
                instance();

                return { [FIELDS[operation]]: true };
            case 'RailwaySetLimits': {
                const target = instance(v.input);
                target.limits = { ...target.limits, ...(v.input.vCPUs !== undefined ? { cpu: v.input.vCPUs } : {}), ...(v.input.memoryGB !== undefined ? { memoryBytes: v.input.memoryGB * 1024 ** 3 } : {}) };

                return { serviceInstanceLimitsUpdate: true };
            }
            case 'RailwaySetReplicas':
                instance().replicas = v.numReplicas;

                return { serviceInstanceUpdate: true };
            case 'RailwayProjectCreate': {
                this.workspaceFor(String(v.input.workspaceId), token);
                const [id, environmentId] = [this.nextId('prj-new'), this.nextId('env-new')];
                this.project(id, v.input.name, v.input.workspaceId).environment(environmentId, id, 'production');

                return { projectCreate: { id, name: v.input.name, workspaceId: v.input.workspaceId, baseEnvironmentId: environmentId, environments: connection([{ id: environmentId, name: 'production' }]) } };
            }
            case 'RailwayServiceCreate': {
                const environment = this.environmentFor(String(v.input.environmentId), token);
                const id = this.nextId('svc-new');
                this.service(id, environment.projectId, v.input.name, environment.id, { source: { image: v.input.source?.image ?? null, repo: v.input.source?.repo ?? null } });
                this.deploy(id, environment.id, 'QUEUED', { meta: {} });

                return { serviceCreate: { id, name: v.input.name, projectId: environment.projectId } };
            }
            case 'RailwayTemplate': {
                const service = { name: v.code, source: { image: `${v.code}:latest` }, variables: {}, volumeMounts: { [`tpl-${v.code}-volume`]: { mountPath: '/data' } } };

                return { template: { id: `tpl-${v.code}`, code: v.code, name: v.code, serializedConfig: { services: { [`tpl-${v.code}-service`]: service } } } };
            }
            case 'RailwayTemplateDeploy': {
                const environment = this.environmentFor(String(v.input.environmentId), token);
                this.deploying.push({ projectId: environment.projectId, environmentId: environment.id, config: structuredClone(v.input.serializedConfig) });

                return { templateDeployV2: { projectId: environment.projectId, workflowId: this.nextId('wf') } };
            }
            case 'RailwayServiceDomainCreate': {
                const target = instance(v.input);
                const domain = `${slug(this.services.get(target.serviceId)!.name)}-${slug(this.environments.get(target.environmentId)!.name)}.up.railway.app`;
                target.domains.push(domain);

                return { serviceDomainCreate: { id: this.nextId('dom'), domain, targetPort: null } };
            }
            case 'RailwayServiceDelete':
                this.instances.delete(instance({ serviceId: v.id, environmentId: v.environmentId }).environmentId + ':' + v.id);

                return { serviceDelete: true };
            default:
                throw new Invalid(`Unknown operation "${operation}".`);
        }
    }

    private environmentNode(environment: FakeRailwayEnvironment): Json {
        const instances = [...this.instances.values()].filter((i) => i.environmentId === environment.id);

        return { id: environment.id, name: environment.name, isEphemeral: environment.ephemeral, canAccess: !environment.restricted, serviceInstances: connection(instances.map((i) => this.instanceNode(i))) };
    }

    private instanceNode(instance: FakeRailwayInstance): Json {
        const list = this.deploymentsOf(instance.serviceId, instance.environmentId);
        const latest = list[0] ?? null;
        // The one serving: the newest with a container, which a newer failed or cancelled deploy doesn't replace.
        const running = list.find((d) => ['SUCCESS', 'SLEEPING', 'CRASHED'].includes(d.status)) ?? null;
        const domains = (railway: boolean) => instance.domains.filter((domain) => RAILWAY_DOMAIN.test(domain) === railway).map((domain) => ({ domain }));

        return {
            serviceId: instance.serviceId,
            serviceName: this.services.get(instance.serviceId)!.name,
            environmentId: instance.environmentId,
            region: instance.region,
            numReplicas: instance.replicas,
            source: instance.source,
            latestDeployment: latest && { id: latest.id, status: latest.status, createdAt: latest.createdAt, deploymentStopped: latest.stopped, canRedeploy: true, canRollback: latest.canRollback },
            activeDeployments: running === null ? [] : [{ id: running.id, status: running.status, createdAt: running.createdAt, deploymentStopped: running.stopped }],
            domains: { serviceDomains: domains(true), customDomains: domains(false) },
        };
    }

    private reach(token: string): string[] {
        return this.tokens.get(token) ?? [];
    }

    private workspaceFor(id: string, token: string): void {
        if (!this.workspaces.has(id)) throw new Answer('Workspace not found');
        if (!this.reach(token).includes(id)) throw refused();
    }

    private environmentFor(id: string, token: string): FakeRailwayEnvironment {
        const environment = this.environments.get(id);
        if (environment === undefined) throw new Answer('Environment not found');
        this.workspaceFor(this.projects.get(environment.projectId)!.workspaceId, token);
        if (environment.restricted) throw refused();

        return environment;
    }

    private instanceFor(serviceId: string, environmentId: string, token: string): FakeRailwayInstance {
        this.environmentFor(environmentId, token);
        const instance = this.instances.get(environmentId + ':' + serviceId);
        if (instance === undefined) throw new Answer('Service instance not found');

        return instance;
    }

    private deploymentFor(id: string, token: string): FakeRailwayDeployment {
        const deployment = this.deployments.get(id);
        if (deployment === undefined) throw new Answer('Deployment not found');
        this.instanceFor(deployment.serviceId, deployment.environmentId, token);

        return deployment;
    }

    private environmentsOf(projectId: string): FakeRailwayEnvironment[] {
        return [...this.environments.values()].filter((environment) => environment.projectId === projectId);
    }

    private nextId(prefix: string): string {
        const n = (this.made.get(prefix) ?? 0) + 1;
        this.made.set(prefix, n);

        return `${prefix}-${n}`;
    }
}
