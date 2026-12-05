/**
 * A stand-in for Railway's public GraphQL API (backboard.railway.com/graphql/v2), so tests
 * never call the real one. It keeps workspaces → projects → environments → service
 * instances, and deployments by id, answers by the operation's name (`query RailwayProjects`),
 * records every call, and fails the next call to an operation on demand.
 *
 * It answers like Railway: a token it doesn't know, or a workspace, project or environment
 * the token can't reach, is a 200 with `errors: [{ message: 'Not Authorized' }]` and
 * `data: null`. One restricted environment (`canAccess: false`) inside a project read
 * nulls the whole answer, as it does there. Connections honour `first` and `after`.
 *
 *   const railway = FakeRailway.install();
 *   railway.failNext('RailwayProjects', 429);
 *   railway.deploy('svc-web', 'env-shop-prod', 'CRASHED');
 *   expect(railway.operations()).toEqual(['RailwayTokenContext', 'RailwayProjects']);
 *
 * Seeded: workspaces ws-acme (Acme) and ws-side (Side projects). TOKEN is a workspace token
 * for Acme, ACCOUNT_TOKEN an account token that sees both.
 *   Acme  prj-shop "shop":  env-shop-prod "production", env-shop-pr "shop-pr-12" (ephemeral)
 *         prj-blog "Blog":  env-blog-prod "production", env-blog-staging "staging" (restricted)
 *   Side  prj-lab  "Lab":   env-lab-prod "production"
 * with services and deployments in each (see seed()).
 *
 * For the sync it also keeps each service's metrics (a level per measurement, answered at
 * every sample in the window asked for, or samples set by hand, averaged per sample rate),
 * volumes, each workspace's usage (by project, environment and service, summed by what the
 * document groups by), estimates per project and the bill. Only an admin's token reads the
 * bill (ACCOUNT_TOKEN in both workspaces); others get "Not Authorized".
 *
 *   railway.metrics('svc-web', 'env-shop-prod', { CPU_USAGE: 0.5 });
 *   railway.usage('ws-acme', [{ projectId: 'prj-shop', environmentId: 'env-shop-prod', serviceId: 'svc-web', measurement: 'CPU_USAGE', value: 4320 }]);
 *
 * For managing an imported service it lists a service's deployments newest first (each with
 * `meta { commitHash, commitMessage }`), answers each deployment's build and runtime log,
 * each instance's limits (the plan's, PLAN_LIMITS, unless set) and the mutations:
 * a restart counts on the deployment, a redeploy, a deploy of the latest commit and a roll
 * back each make a new BUILDING deployment, a stop sets `stopped`, a cancel makes it REMOVED,
 * and limits and replicas are kept on the instance.
 *
 *   railway.log('dep-1', 'deploy', ['Listening on :8080']);
 *   railway.deployments.get('dep-1')!.restarts   // 1 after a restart
 *
 * For making services it answers projectCreate (a project with a `production` environment,
 * ids `prj-new-1`, `env-new-1`, ...), serviceCreate (`svc-new-1`, ...; with an environment and
 * a source it has a QUEUED deployment there; a repository in `hiddenRepos`, like
 * `owner/missing`, is refused in Railway's words), template (postgres, redis, mysql, mongo,
 * one service each) and templateDeployV2, whose services only show after finishTemplates(),
 * serviceDomainCreate (`{service}-{environment}.up.railway.app`) and serviceDelete, which a
 * token that's only a member of the workspace (member()) gets "Not Authorized" for.
 *
 *   railway.member(FakeRailway.TOKEN, ['ws-acme']);
 *   railway.finishTemplates();   // ['svc-new-1']
 */
import { type FakeResponse, FailedConnection, Http, type Request } from '@/server/httpClient';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

export interface FakeRailwayWorkspace {
    id: string;
    name: string;
}

export interface FakeRailwayProject {
    id: string;
    name: string;
    workspaceId: string;
}

export interface FakeRailwayEnvironment {
    id: string;
    name: string;
    projectId: string;
    ephemeral: boolean;
    /** No token can open it: canAccess is false and reading inside it is "Not Authorized". */
    restricted: boolean;
}

export interface FakeRailwayService {
    id: string;
    name: string;
    projectId: string;
}

export interface FakeRailwayInstance {
    serviceId: string;
    environmentId: string;
    region: string | null;
    replicas: number | null;
    source: { image: string | null; repo: string | null } | null;
    serviceDomains: string[];
    customDomains: string[];
    latestDeploymentId: string | null;
    /** The limits set for it (serviceInstanceLimitsUpdate), or null for the plan's. */
    limits: { cpu?: number; memoryBytes?: number } | null;
}

export interface FakeRailwayDeployment {
    id: string;
    serviceId: string;
    environmentId: string;
    status: string;
    createdAt: string;
    stopped: boolean;
    canRedeploy: boolean;
    canRollback: boolean;
    /** Railway's untyped `meta`: commitHash, commitMessage, ... */
    meta: Json;
    /** How many times deploymentRestart restarted it. */
    restarts: number;
    /** The deployment a roll back or redeploy was made from. */
    from: string | null;
}

export interface FakeRailwayLogLine {
    timestamp: string;
    message: string;
    severity: string | null;
}

export interface FakeRailwayVolume {
    serviceId: string;
    environmentId: string;
    mountPath: string;
    sizeMB: number;
    currentSizeMB: number;
}

/** One measurement of usage this billing period, in Railway's units (vCPU-minutes, GB-minutes, GB). */
export interface FakeRailwayUsage {
    projectId: string;
    environmentId: string | null;
    serviceId: string | null;
    measurement: string;
    value: number;
}

export interface FakeRailwayEstimate {
    projectId: string;
    measurement: string;
    estimatedValue: number;
}

export interface FakeRailwayBill {
    currentUsage: number;
    start: string;
    end: string;
}

export interface FakeRailwayCall {
    operation: string;
    variables: Json;
    token: string | null;
}

export interface FakeRailwayTemplate {
    id: string;
    code: string;
    name: string;
    serializedConfig: Json;
}

/** A template deployed into an environment whose services aren't made yet. */
export interface FakeRailwayTemplateDeploy {
    templateId: string;
    projectId: string;
    environmentId: string;
    serializedConfig: Json;
    workflowId: string;
}

interface Failure {
    status: number;
    body: Json;
    headers: Record<string, string>;
}

export class FakeRailway {
    /** A workspace token for Acme. */
    static readonly TOKEN = 'rw-ws-acme-0b8c6f0e-6a41-4d7e-9a7c-2f1c3d4e5f60';

    /** An account token: Acme and Side projects. */
    static readonly ACCOUNT_TOKEN = 'rw-account-5d2e8a1b-3c4f-4a6b-8d9e-0f1a2b3c4d5e';

    /** A project token, which Railway only takes in its own header: as a Bearer token it's refused. */
    static readonly PROJECT_TOKEN = 'rw-project-9e8d7c6b-5a49-4382-a1b0-c9d8e7f6a5b4';

    /** What a service may use when no limits are set for it: Hobby's 8 vCPU and 8 GB. */
    static readonly PLAN_LIMITS = { cpu: 8, memoryBytes: 8 * 1024 ** 3 };

    /** token → the workspaces it reaches. */
    tokens = new Map<string, string[]>();

    workspaces = new Map<string, FakeRailwayWorkspace>();

    projects = new Map<string, FakeRailwayProject>();

    environments = new Map<string, FakeRailwayEnvironment>();

    services = new Map<string, FakeRailwayService>();

    /** By `environmentId:serviceId`. */
    instances = new Map<string, FakeRailwayInstance>();

    deployments = new Map<string, FakeRailwayDeployment>();

    /** By deployment id. */
    logs = new Map<string, { build: FakeRailwayLogLine[]; deploy: FakeRailwayLogLine[] }>();

    /** By `environmentId:serviceId`: each measurement's level, the value of every sample. */
    levels = new Map<string, Record<string, number>>();

    /** By `environmentId:serviceId`: samples set by hand, [unix seconds, value], used instead of the level. */
    series = new Map<string, Record<string, [number, number][]>>();

    volumes: FakeRailwayVolume[] = [];

    /** By workspace id. */
    usages = new Map<string, FakeRailwayUsage[]>();

    /** By workspace id. */
    estimates = new Map<string, FakeRailwayEstimate[]>();

    /** By workspace id. */
    bills = new Map<string, FakeRailwayBill>();

    /** token → the workspaces it's an admin of, the only ones whose bill it reads. */
    admins = new Map<string, string[]>();

    /** Usage comes without its environment even when grouped by it (Railway's behaviour there is unverified). */
    usageWithoutEnvironments = false;

    /** token → the workspaces it's only a member of there: it can't delete services in them. */
    members = new Map<string, string[]>();

    /** By code. */
    templates = new Map<string, FakeRailwayTemplate>();

    /** Templates deployed whose services finishTemplates() hasn't made yet. */
    deploying: FakeRailwayTemplateDeploy[] = [];

    /** GitHub repositories Railway's GitHub app can't see. */
    hiddenRepos = new Set<string>(['owner/missing']);

    calls: FakeRailwayCall[] = [];

    /** The most requests that were waiting for an answer at once. */
    maxInFlight = 0;

    /** Requests left this hour, sent back in X-RateLimit-Remaining. */
    remaining = 1000;

    private inFlight = 0;

    private failures: Record<string, Failure[]> = {};

    private nextDeployment = 1;

    private nextTrace = 1000;

    /** By prefix: the last number given to what projectCreate, serviceCreate, templateDeployV2 and serviceDomainCreate make. */
    private made = new Map<string, number>();

    static install(strict = true): FakeRailway {
        const fake = new FakeRailway().seed();
        if (strict) {
            Http.preventStrayRequests();
        }
        Http.fake({ 'backboard.railway.com/*': (request: Request) => fake.handle(request) });

        return fake;
    }

    /** The calls' operation names, in order. */
    operations(): string[] {
        return this.calls.map((call) => call.operation);
    }

    /**
     * Fails the next call of an operation (RailwayTokenContext, RailwayProjects, ...): the
     * status with a body like Railway's (429 with Retry-After: 1), or the body and headers given.
     * Status 0 is a connection that never answered.
     */
    failNext(operation: string, status: number, body: Json = null, headers: Record<string, string> = {}): this {
        (this.failures[operation] ??= []).push({ status, body, headers });

        return this;
    }

    grant(token: string, workspaceIds: string[]): this {
        this.tokens.set(token, workspaceIds);

        return this;
    }

    revoke(token: string): this {
        this.tokens.delete(token);

        return this;
    }

    workspace(id: string, name: string): this {
        this.workspaces.set(id, { id, name });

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

    restrict(environmentId: string, restricted = true): this {
        this.environments.get(environmentId)!.restricted = restricted;

        return this;
    }

    service(id: string, projectId: string, name: string): this {
        this.services.set(id, { id, name, projectId });

        return this;
    }

    /** The service in an environment, with what it runs from and its domains. */
    instance(serviceId: string, environmentId: string, overrides: Partial<FakeRailwayInstance> = {}): this {
        const key = environmentId + ':' + serviceId;
        this.instances.set(key, {
            serviceId,
            environmentId,
            region: 'us-west2',
            replicas: 1,
            source: null,
            serviceDomains: [],
            customDomains: [],
            latestDeploymentId: null,
            limits: null,
            ...this.instances.get(key),
            ...overrides,
        });

        return this;
    }

    /**
     * A new deployment that becomes the service's latest in the environment, newer than every
     * one before it, with a commit in its meta. Returns its id.
     */
    deploy(serviceId: string, environmentId: string, status: string, overrides: Partial<FakeRailwayDeployment> = {}): string {
        const n = this.nextDeployment++;
        const deployment: FakeRailwayDeployment = {
            id: 'dep-' + n,
            serviceId,
            environmentId,
            status,
            createdAt: new Date(Date.UTC(2026, 11, 1, 10, n)).toISOString(),
            stopped: false,
            canRedeploy: true,
            canRollback: false,
            meta: { commitHash: n.toString(16).padStart(40, 'c'), commitMessage: `Change ${n}\n\nWith a body.`, branch: 'main' },
            restarts: 0,
            from: null,
            ...overrides,
        };
        this.deployments.set(deployment.id, deployment);
        this.instance(serviceId, environmentId, { latestDeploymentId: deployment.id });

        return deployment.id;
    }

    /** Lines of a deployment's build or runtime log: messages, or whole lines. */
    log(deploymentId: string, kind: 'build' | 'deploy', lines: (string | Partial<FakeRailwayLogLine>)[]): this {
        const logs = this.logs.get(deploymentId) ?? { build: [], deploy: [] };
        logs[kind].push(
            ...lines.map((line, i): FakeRailwayLogLine => ({
                timestamp: new Date(Date.UTC(2026, 11, 1, 12, 0, logs[kind].length + i)).toISOString(),
                severity: 'info',
                message: '',
                ...(typeof line === 'string' ? { message: line } : line),
            })),
        );
        this.logs.set(deploymentId, logs);

        return this;
    }

    /** The service's deployments in the environment, newest first. */
    deploymentsOf(serviceId: string, environmentId: string): FakeRailwayDeployment[] {
        return [...this.deployments.values()]
            .filter((deployment) => deployment.serviceId === serviceId && deployment.environmentId === environmentId)
            .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    }

    /** The service's level of each measurement given (CPU_USAGE in vCPUs, MEMORY_USAGE_GB, ...), answered at every sample. */
    metrics(serviceId: string, environmentId: string, levels: Record<string, number>): this {
        const key = environmentId + ':' + serviceId;
        this.levels.set(key, { ...this.levels.get(key), ...levels });

        return this;
    }

    /** Samples of one measurement, [unix seconds, value], answered instead of its level. */
    samples(serviceId: string, environmentId: string, measurement: string, points: [number, number][]): this {
        const key = environmentId + ':' + serviceId;
        this.series.set(key, { ...this.series.get(key), [measurement]: points });

        return this;
    }

    /** Takes a service's metrics away, as for one that doesn't run. */
    noMetrics(serviceId: string, environmentId: string): this {
        this.levels.delete(environmentId + ':' + serviceId);
        this.series.delete(environmentId + ':' + serviceId);

        return this;
    }

    volume(serviceId: string, environmentId: string, mountPath: string, sizeMB: number, currentSizeMB: number): this {
        this.volumes.push({ serviceId, environmentId, mountPath, sizeMB, currentSizeMB });

        return this;
    }

    /** The workspace's usage this billing period, instead of what it had. */
    usage(workspaceId: string, usage: FakeRailwayUsage[]): this {
        this.usages.set(workspaceId, usage);

        return this;
    }

    /** What Railway expects the workspace's projects to use by the end of the period, instead of what it had. */
    estimate(workspaceId: string, estimates: FakeRailwayEstimate[]): this {
        this.estimates.set(workspaceId, estimates);

        return this;
    }

    bill(workspaceId: string, currentUsage: number, start = '2026-11-20T00:00:00.000Z', end = '2026-12-20T00:00:00.000Z'): this {
        this.bills.set(workspaceId, { currentUsage, start, end });

        return this;
    }

    /** The workspaces whose bill the token reads. */
    admin(token: string, workspaceIds: string[]): this {
        this.admins.set(token, workspaceIds);

        return this;
    }

    /** The workspaces where the token's role is Member: it can make services there but not delete them. */
    member(token: string, workspaceIds: string[]): this {
        this.members.set(token, workspaceIds);

        return this;
    }

    /**
     * Makes the services of every template deployed so far, as Railway's workflow does a
     * moment after templateDeployV2 answers: each with the config's name and image, and a
     * DEPLOYING deployment. Returns their ids.
     */
    finishTemplates(): string[] {
        const made: string[] = [];
        for (const deploy of this.deploying.splice(0)) {
            for (const config of Object.values((deploy.serializedConfig?.services ?? {}) as Record<string, Json>)) {
                const id = this.nextId('svc-new');
                this.service(id, deploy.projectId, String(config?.name ?? 'service')).instance(id, deploy.environmentId, { source: { image: config?.source?.image ?? null, repo: null } });
                this.deploy(id, deploy.environmentId, 'DEPLOYING', { meta: {} });
                made.push(id);
            }
        }

        return made;
    }

    /** More projects in a workspace (`Project 01` …), each with a production environment and one service. */
    manyProjects(count: number, workspaceId = 'ws-acme'): this {
        for (let i = 1; i <= count; i++) {
            const id = `prj-bulk-${String(i).padStart(3, '0')}`;
            this.project(id, `Project ${String(i).padStart(3, '0')}`, workspaceId)
                .environment(id + '-prod', id, 'production')
                .service(id + '-app', id, 'app');
            this.deploy(id + '-app', id + '-prod', 'SUCCESS');
        }

        return this;
    }

    seed(): this {
        this.grant(FakeRailway.TOKEN, ['ws-acme']).grant(FakeRailway.ACCOUNT_TOKEN, ['ws-acme', 'ws-side']);
        this.workspace('ws-acme', 'Acme').workspace('ws-side', 'Side projects');

        this.project('prj-shop', 'shop', 'ws-acme')
            .environment('env-shop-prod', 'prj-shop', 'production')
            .environment('env-shop-pr', 'prj-shop', 'shop-pr-12', { ephemeral: true })
            .service('svc-web', 'prj-shop', 'web')
            .service('svc-api', 'prj-shop', 'API')
            .service('svc-worker', 'prj-shop', 'worker')
            .service('svc-db', 'prj-shop', 'Postgres')
            .service('svc-cron', 'prj-shop', 'cron')
            .instance('svc-web', 'env-shop-prod', {
                region: 'europe-west4',
                replicas: 2,
                source: { image: null, repo: 'acme/shop' },
                customDomains: ['shop.example.com'],
                serviceDomains: ['web-production.up.railway.app'],
            })
            .instance('svc-api', 'env-shop-prod', { source: { image: null, repo: 'acme/api' } })
            .instance('svc-worker', 'env-shop-prod', { source: { image: null, repo: 'acme/shop' } })
            .instance('svc-db', 'env-shop-prod', { source: { image: 'ghcr.io/railwayapp-templates/postgres-ssl:16', repo: null } })
            .instance('svc-cron', 'env-shop-prod', { region: null, replicas: null })
            .instance('svc-web', 'env-shop-pr', { source: { image: null, repo: 'acme/shop' }, serviceDomains: ['web-shop-pr-12.up.railway.app'] });
        this.deploy('svc-web', 'env-shop-prod', 'SUCCESS', { canRollback: true });
        this.deploy('svc-api', 'env-shop-prod', 'CRASHED');
        this.deploy('svc-worker', 'env-shop-prod', 'BUILDING', { canRedeploy: false });
        this.deploy('svc-db', 'env-shop-prod', 'SUCCESS');
        this.deploy('svc-web', 'env-shop-pr', 'DEPLOYING', { canRedeploy: false });

        this.project('prj-blog', 'Blog', 'ws-acme')
            .environment('env-blog-prod', 'prj-blog', 'production')
            .environment('env-blog-staging', 'prj-blog', 'staging', { restricted: true })
            .service('svc-ghost', 'prj-blog', 'ghost')
            .service('svc-mysql', 'prj-blog', 'MySQL')
            .instance('svc-ghost', 'env-blog-prod', { source: { image: 'ghost:5', repo: null }, customDomains: ['blog.example.com'] })
            .instance('svc-mysql', 'env-blog-prod', { source: { image: 'mysql:8', repo: null } })
            .instance('svc-ghost', 'env-blog-staging', { source: { image: 'ghost:5', repo: null } });
        this.deploy('svc-ghost', 'env-blog-prod', 'SLEEPING');
        this.deploy('svc-mysql', 'env-blog-prod', 'SUCCESS', { stopped: true });
        this.deploy('svc-ghost', 'env-blog-staging', 'SUCCESS');

        this.project('prj-lab', 'Lab', 'ws-side').environment('env-lab-prod', 'prj-lab', 'production').service('svc-bot', 'prj-lab', 'bot').instance('svc-bot', 'env-lab-prod', {
            source: { image: null, repo: 'sam/bot' },
        });
        this.deploy('svc-bot', 'env-lab-prod', 'FAILED');

        this.seedUsage();
        this.seedTemplates();

        return this;
    }

    /** Railway's database templates, one service each, shaped like the real ones (fewer variables). */
    private seedTemplates(): void {
        const template = (code: string, name: string, service: string, image: string, mountPath: string): void => {
            this.templates.set(code, {
                id: `tpl-${code}`,
                code,
                name,
                serializedConfig: {
                    services: {
                        [`tpl-${code}-service`]: {
                            icon: `https://devicons.railway.app/i/${code}.svg`,
                            name: service,
                            source: { image },
                            variables: { RAILWAY_PRIVATE_HOST: { isOptional: false, description: 'Railway Private Domain Name.', defaultValue: '${{RAILWAY_PRIVATE_DOMAIN}}' } },
                            networking: { tcpProxies: {}, serviceDomains: {} },
                            volumeMounts: { [`tpl-${code}-volume`]: { mountPath } },
                        },
                    },
                },
            });
        };
        template('postgres', 'PostgreSQL', 'Postgres', 'ghcr.io/railwayapp-templates/postgres-ssl:18', '/var/lib/postgresql/data');
        template('redis', 'Redis', 'Redis', 'redis:8.2', '/data');
        template('mysql', 'MySQL', 'MySQL', 'mysql:8', '/var/lib/mysql');
        template('mongo', 'MongoDB', 'MongoDB', 'ghcr.io/railwayapp-templates/mongo-ha/mongo:8.0', '/data/db');
    }

    /**
     * Metrics, volumes, usage, estimates and bills. In dollars at Railway's prices, Acme's
     * usage is web $7.50, Postgres $12.80, API $1.20, web in shop-pr-12 $0.60, ghost $2.00, a
     * deleted shop service $0.20 and Blog's backups $0.15 ($24.45 in all); Side's bot $1.40.
     * Acme's estimate is shop $41 and Blog $6.50, Side's Lab $7.
     */
    private seedUsage(): void {
        const limits = { CPU_LIMIT: 8, MEMORY_LIMIT_GB: 8 };
        this.metrics('svc-web', 'env-shop-prod', { ...limits, CPU_USAGE: 0.25, MEMORY_USAGE_GB: 0.5, NETWORK_RX_GB: 0.002, NETWORK_TX_GB: 0.004 })
            .metrics('svc-api', 'env-shop-prod', { ...limits, CPU_USAGE: 0.01, MEMORY_USAGE_GB: 0.1, NETWORK_RX_GB: 0, NETWORK_TX_GB: 0 })
            .metrics('svc-db', 'env-shop-prod', { ...limits, CPU_USAGE: 0.1, MEMORY_USAGE_GB: 0.3, DISK_USAGE_GB: 0.8, NETWORK_RX_GB: 0.0001, NETWORK_TX_GB: 0.0001 })
            .metrics('svc-web', 'env-shop-pr', { ...limits, CPU_USAGE: 0.02, MEMORY_USAGE_GB: 0.2, NETWORK_RX_GB: 0, NETWORK_TX_GB: 0 })
            .metrics('svc-mysql', 'env-blog-prod', { DISK_USAGE_GB: 1.2 })
            .metrics('svc-bot', 'env-lab-prod', { ...limits, CPU_USAGE: 0.01, MEMORY_USAGE_GB: 0.05 })
            .volume('svc-db', 'env-shop-prod', '/var/lib/postgresql/data', 5000, 812.5)
            .volume('svc-mysql', 'env-blog-prod', '/var/lib/mysql', 5000, 1228.8);

        const spent = (projectId: string, environmentId: string | null, serviceId: string | null, values: Record<string, number>): FakeRailwayUsage[] =>
            Object.entries(values).map(([measurement, value]) => ({ projectId, environmentId, serviceId, measurement, value }));
        this.usage('ws-acme', [
            ...spent('prj-shop', 'env-shop-prod', 'svc-web', { CPU_USAGE: 4320, MEMORY_USAGE_GB: 21600, NETWORK_TX_GB: 10 }),
            ...spent('prj-shop', 'env-shop-prod', 'svc-db', { CPU_USAGE: 2160, MEMORY_USAGE_GB: 43200, DISK_USAGE_GB: 432000, BACKUP_USAGE_GB: 86400 }),
            ...spent('prj-shop', 'env-shop-prod', 'svc-api', { CPU_USAGE: 432, MEMORY_USAGE_GB: 4320 }),
            ...spent('prj-shop', 'env-shop-pr', 'svc-web', { CPU_USAGE: 216, MEMORY_USAGE_GB: 2160 }),
            ...spent('prj-blog', 'env-blog-prod', 'svc-ghost', { MEMORY_USAGE_GB: 8640 }),
            ...spent('prj-shop', 'env-shop-prod', 'svc-deleted', { CPU_USAGE: 432 }),
            ...spent('prj-blog', null, null, { BACKUP_USAGE_GB: 43200 }),
        ]).usage('ws-side', spent('prj-lab', 'env-lab-prod', 'svc-bot', { CPU_USAGE: 864, MEMORY_USAGE_GB: 4320 }));

        this.estimate('ws-acme', [
            { projectId: 'prj-shop', measurement: 'CPU_USAGE', estimatedValue: 21600 },
            { projectId: 'prj-shop', measurement: 'MEMORY_USAGE_GB', estimatedValue: 129600 },
            { projectId: 'prj-shop', measurement: 'NETWORK_TX_GB', estimatedValue: 20 },
            { projectId: 'prj-blog', measurement: 'MEMORY_USAGE_GB', estimatedValue: 21600 },
            { projectId: 'prj-blog', measurement: 'DISK_USAGE_GB', estimatedValue: 432000 },
        ]).estimate('ws-side', [
            { projectId: 'prj-lab', measurement: 'CPU_USAGE', estimatedValue: 4320 },
            { projectId: 'prj-lab', measurement: 'MEMORY_USAGE_GB', estimatedValue: 21600 },
        ]);

        this.bill('ws-acme', 26.12).bill('ws-side', 1.4).admin(FakeRailway.ACCOUNT_TOKEN, ['ws-acme', 'ws-side']);
    }

    async handle(request: Request): Promise<FakeResponse | FailedConnection> {
        this.inFlight++;
        this.maxInFlight = Math.max(this.maxInFlight, this.inFlight);
        try {
            // Let every request sent at the same time arrive before any is answered.
            await new Promise<void>((resolve) => setImmediate(resolve));

            return this.respond(request);
        } finally {
            this.inFlight--;
        }
    }

    private respond(request: Request): FakeResponse | FailedConnection {
        if (request.method() !== 'POST' || new URL(request.url()).pathname !== '/graphql/v2') {
            return Http.response('Not Found', 404);
        }
        const data = request.data();
        const document = typeof data?.query === 'string' ? data.query : '';
        const variables = data?.variables !== null && typeof data?.variables === 'object' ? data.variables : {};
        const operation = typeof data?.operationName === 'string' && data.operationName !== '' ? data.operationName : (/^\s*(?:query|mutation)\s+(\w+)/m.exec(document.replace(/#[^\n]*/g, ''))?.[1] ?? 'unknown');
        const bearer = /^Bearer (.+)$/.exec(request.header('Authorization')[0] ?? '')?.[1] ?? null;
        this.calls.push({ operation, variables, token: bearer });
        this.remaining = Math.max(0, this.remaining - 1);

        const failure = (this.failures[operation] ?? []).shift();
        if (failure !== undefined) {
            if (failure.status === 0) return new FailedConnection('cURL error 7: Failed to connect to backboard.railway.com port 443');
            const limited = failure.status === 429;
            const body = failure.body ?? (limited ? { errors: [{ message: 'Rate limit exceeded' }] } : { errors: [{ message: 'Internal server error', extensions: { code: 'INTERNAL_SERVER_ERROR' } }], data: null });

            return Http.response(body, failure.status, { ...(limited ? { 'Retry-After': '1' } : {}), ...this.limitHeaders(), ...failure.headers });
        }

        const token = bearer !== null && this.tokens.has(bearer) ? bearer : null;
        if (token === null) return this.notAuthorized(firstField(document));

        try {
            return Http.response({ data: this.answer(operation, document, variables, token) }, 200, this.limitHeaders());
        } catch (e) {
            if (e instanceof Refused) return this.notAuthorized(e.path);
            if (e instanceof Missing) return this.error(e.message, e.path);
            if (e instanceof Invalid) {
                return Http.response({ errors: [{ message: e.message, extensions: { code: 'GRAPHQL_VALIDATION_FAILED' }, traceId: this.trace() }] }, 400, this.limitHeaders());
            }
            throw e;
        }
    }

    private answer(operation: string, document: string, v: Json, token: string): Json {
        switch (operation) {
            case 'RailwayTokenContext':
                return { apiToken: { workspaces: this.reach(token).map((id) => ({ id, name: this.workspaces.get(id)!.name })) } };
            case 'RailwayProjects':
                return { projects: this.projectsPage(document, v, token) };
            case 'RailwayProjectDetail':
                return { project: this.projectNode(document, String(v.projectId ?? ''), token) };
            case 'RailwayEnvironmentDetail':
                return { environment: this.environmentDetail(document, String(v.environmentId ?? ''), token) };
            case 'RailwayServiceMetrics':
                return this.metricsAnswer(document, v, token);
            case 'RailwayUsage':
                return { usage: this.usageAnswer(document, String(v.workspaceId ?? ''), token) };
            case 'RailwayEstimatedUsage':
                return { estimatedUsage: this.estimateAnswer(document, String(v.workspaceId ?? ''), token) };
            case 'RailwayBilling':
                return { workspace: this.billAnswer(String(v.workspaceId ?? ''), token) };
            case 'RailwayDeployments':
                return { deployments: this.deploymentsAnswer(document, v, token) };
            case 'RailwayDeploymentLogs':
                return { deploymentLogs: this.logsAnswer(this.reachableDeployment(String(v.deploymentId ?? ''), token, 'deploymentLogs'), 'deploy', v.limit) };
            case 'RailwayBuildLogs':
                return { buildLogs: this.logsAnswer(this.reachableDeployment(String(v.deploymentId ?? ''), token, 'buildLogs'), 'build', v.limit) };
            case 'RailwayLimits': {
                const instance = this.reachableInstance(String(v.serviceId ?? ''), String(v.environmentId ?? ''), token, 'serviceInstanceLimits');
                const limits = { ...FakeRailway.PLAN_LIMITS, ...instance.limits };

                return {
                    serviceInstanceLimits: { containers: { cpu: limits.cpu, memoryBytes: limits.memoryBytes } },
                    serviceInstanceLimitOverride: instance.limits === null ? null : { containers: { ...instance.limits } },
                };
            }
            case 'RailwayRestartDeployment': {
                this.reachableDeployment(String(v.id ?? ''), token, 'deploymentRestart').restarts++;

                return { deploymentRestart: true };
            }
            case 'RailwayStopDeployment': {
                this.reachableDeployment(String(v.id ?? ''), token, 'deploymentStop').stopped = true;

                return { deploymentStop: true };
            }
            case 'RailwayRedeployService': {
                this.reachableInstance(String(v.serviceId ?? ''), String(v.environmentId ?? ''), token, 'serviceInstanceRedeploy');
                const latest = this.deploymentsOf(String(v.serviceId), String(v.environmentId))[0];
                if (latest === undefined) throw new Missing('No deployment found to redeploy', ['serviceInstanceRedeploy']);
                this.deploy(latest.serviceId, latest.environmentId, 'BUILDING', { meta: { ...latest.meta }, from: latest.id });

                return { serviceInstanceRedeploy: true };
            }
            case 'RailwayDeployLatest': {
                const instance = this.reachableInstance(String(v.serviceId ?? ''), String(v.environmentId ?? ''), token, 'serviceInstanceDeploy');
                if (document.includes('latestCommit: true') === false) throw new Invalid('Expected latestCommit: true.');
                this.deploy(instance.serviceId, instance.environmentId, 'BUILDING');

                return { serviceInstanceDeploy: true };
            }
            case 'RailwayRollbackDeployment': {
                const target = this.reachableDeployment(String(v.id ?? ''), token, 'deploymentRollback');
                if (!target.canRollback) throw new Missing('Deployment cannot be rolled back', ['deploymentRollback']);
                this.deploy(target.serviceId, target.environmentId, 'BUILDING', { meta: { ...target.meta }, from: target.id });

                return { deploymentRollback: true };
            }
            case 'RailwayCancelDeployment': {
                const target = this.reachableDeployment(String(v.id ?? ''), token, 'deploymentCancel');
                if (!['QUEUED', 'WAITING', 'INITIALIZING', 'BUILDING', 'DEPLOYING'].includes(target.status)) throw new Missing('Deployment is not in progress', ['deploymentCancel']);
                target.status = 'REMOVED';
                const active = this.deploymentsOf(target.serviceId, target.environmentId).find((deployment) => deployment.status !== 'REMOVED');
                this.instance(target.serviceId, target.environmentId, { latestDeploymentId: active?.id ?? target.id });

                return { deploymentCancel: true };
            }
            case 'RailwaySetLimits': {
                const input = v.input !== null && typeof v.input === 'object' ? v.input : {};
                const instance = this.reachableInstance(String(input.serviceId ?? ''), String(input.environmentId ?? ''), token, 'serviceInstanceLimitsUpdate');
                instance.limits = {
                    ...instance.limits,
                    ...(typeof input.vCPUs === 'number' ? { cpu: input.vCPUs } : {}),
                    ...(typeof input.memoryGB === 'number' ? { memoryBytes: Math.round(input.memoryGB * 1024 ** 3) } : {}),
                };

                return { serviceInstanceLimitsUpdate: true };
            }
            case 'RailwaySetReplicas': {
                const instance = this.reachableInstance(String(v.serviceId ?? ''), String(v.environmentId ?? ''), token, 'serviceInstanceUpdate');
                instance.replicas = Number(v.numReplicas);

                return { serviceInstanceUpdate: true };
            }
            case 'RailwayProjectCreate':
                return { projectCreate: this.projectCreate(document, objectIn(v.input), token) };
            case 'RailwayServiceCreate':
                return { serviceCreate: this.serviceCreate(objectIn(v.input), token) };
            case 'RailwayTemplate': {
                const template = this.templates.get(String(v.code ?? ''));
                if (template === undefined) throw new Missing('Template not found', ['template']);

                return { template: { id: template.id, code: template.code, name: template.name, serializedConfig: structuredClone(template.serializedConfig) } };
            }
            case 'RailwayTemplateDeploy':
                return { templateDeployV2: this.templateDeploy(objectIn(v.input), token) };
            case 'RailwayServiceDomainCreate': {
                const input = objectIn(v.input);
                const instance = this.reachableInstance(String(input.serviceId ?? ''), String(input.environmentId ?? ''), token, 'serviceDomainCreate');
                const slug = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
                const domain = `${slug(this.services.get(instance.serviceId)!.name)}-${slug(this.environments.get(instance.environmentId)!.name)}.up.railway.app`;
                instance.serviceDomains.push(domain);

                return { serviceDomainCreate: { id: this.nextId('dom'), domain, targetPort: typeof input.targetPort === 'number' ? input.targetPort : null } };
            }
            case 'RailwayServiceDelete': {
                const service = this.services.get(String(v.id ?? ''));
                if (service === undefined) throw new Missing('Service not found', ['serviceDelete']);
                const workspaceId = this.projects.get(service.projectId)!.workspaceId;
                if (!this.reach(token).includes(workspaceId) || (this.members.get(token) ?? []).includes(workspaceId)) throw new Refused(['serviceDelete']);
                const environmentId = typeof v.environmentId === 'string' ? v.environmentId : null;
                for (const [key, instance] of this.instances) {
                    if (instance.serviceId === service.id && (environmentId === null || instance.environmentId === environmentId)) this.instances.delete(key);
                }
                if (environmentId === null) this.services.delete(service.id);

                return { serviceDelete: true };
            }
            default:
                throw new Invalid(`Unknown operation "${operation}".`);
        }
    }

    private projectsPage(document: string, v: Json, token: string): Json {
        const workspaceId = String(v.workspaceId ?? '');
        if (!this.reach(token).includes(workspaceId)) throw new Refused(['projects']);
        const list = [...this.projects.values()].filter((project) => project.workspaceId === workspaceId);

        return connection(list, first(document, 'projects', v, 50), v.after ?? null, (project) => ({
            id: project.id,
            name: project.name,
            environments: connection(this.environmentsOf(project.id), first(document, 'environments', v, 50), null, (environment) => ({
                id: environment.id,
                name: environment.name,
                isEphemeral: environment.ephemeral,
                canAccess: !environment.restricted,
            })),
        }));
    }

    private projectNode(document: string, projectId: string, token: string): Json {
        const project = this.projects.get(projectId);
        if (project === undefined) throw new Missing('Project not found', ['project']);
        if (!this.reach(token).includes(project.workspaceId)) throw new Refused(['project']);
        const environments = this.environmentsOf(projectId);
        const restricted = environments.findIndex((environment) => environment.restricted);
        if (restricted !== -1) throw new Refused(['project', 'environments', 'edges', restricted, 'node', 'serviceInstances']);

        return {
            id: project.id,
            name: project.name,
            services: connection(
                [...this.services.values()].filter((service) => service.projectId === projectId),
                first(document, 'services', {}, 200),
                null,
                (service) => ({ id: service.id, name: service.name }),
            ),
            environments: connection(environments, first(document, 'environments', {}, 50), null, (environment) => this.environmentNode(document, environment)),
        };
    }

    private environmentDetail(document: string, environmentId: string, token: string): Json {
        const environment = this.environments.get(environmentId);
        if (environment === undefined) throw new Missing('Environment not found', ['environment']);
        if (!this.reach(token).includes(this.projects.get(environment.projectId)!.workspaceId) || environment.restricted) throw new Refused(['environment']);

        return this.environmentNode(document, environment);
    }

    private environmentNode(document: string, environment: FakeRailwayEnvironment): Json {
        const instances = [...this.instances.values()].filter((instance) => instance.environmentId === environment.id);

        return {
            id: environment.id,
            name: environment.name,
            isEphemeral: environment.ephemeral,
            canAccess: !environment.restricted,
            serviceInstances: connection(instances, first(document, 'serviceInstances', {}, 200), null, (instance) => this.instanceNode(instance)),
        };
    }

    private instanceNode(instance: FakeRailwayInstance): Json {
        const deployment = instance.latestDeploymentId === null ? null : (this.deployments.get(instance.latestDeploymentId) ?? null);

        return {
            serviceId: instance.serviceId,
            serviceName: this.services.get(instance.serviceId)?.name ?? '',
            environmentId: instance.environmentId,
            region: instance.region,
            numReplicas: instance.replicas,
            source: instance.source,
            latestDeployment:
                deployment === null
                    ? null
                    : {
                          id: deployment.id,
                          status: deployment.status,
                          createdAt: deployment.createdAt,
                          deploymentStopped: deployment.stopped,
                          canRedeploy: deployment.canRedeploy,
                          canRollback: deployment.canRollback,
                      },
            // The one running now: the newest with a container, which a newer failed or cancelled deploy doesn't replace.
            activeDeployments: this.deploymentsOf(instance.serviceId, instance.environmentId)
                .filter((active) => ['SUCCESS', 'SLEEPING', 'CRASHED'].includes(active.status))
                .slice(0, 1)
                .map((active) => ({ id: active.id, status: active.status, createdAt: active.createdAt, deploymentStopped: active.stopped })),
            domains: {
                serviceDomains: instance.serviceDomains.map((domain) => ({ domain })),
                customDomains: instance.customDomains.map((domain) => ({ domain })),
            },
        };
    }

    /**
     * Every service's samples in the environment (or the one in `serviceId`), from startDate to
     * endDate (now when it's left out) a sample every sampleRateSeconds, with the environment's
     * volumes when `volumes` is true.
     */
    private metricsAnswer(document: string, v: Json, token: string): Json {
        const environment = this.environments.get(String(v.environmentId ?? ''));
        const project = environment === undefined ? undefined : this.projects.get(environment.projectId);
        if (environment === undefined || project === undefined || project.id !== v.projectId || !this.reach(token).includes(project.workspaceId) || environment.restricted) {
            throw new Refused(['metrics']);
        }
        const rate = Number.isInteger(v.sampleRateSeconds) && v.sampleRateSeconds > 0 ? Number(v.sampleRateSeconds) : 60;
        const end = Math.floor((typeof v.endDate === 'string' ? Date.parse(v.endDate) : Date.now()) / 1000);
        const start = Math.floor(Date.parse(String(v.startDate ?? '')) / 1000);
        if (!Number.isFinite(start) || !Number.isFinite(end)) throw new Invalid('Variable "$startDate" got an invalid value.');
        const measurements = listIn(document, 'measurements');

        const metrics: Json[] = [];
        for (const instance of [...this.instances.values()].filter((i) => i.environmentId === environment.id && (v.serviceId == null || i.serviceId === v.serviceId))) {
            const key = environment.id + ':' + instance.serviceId;
            for (const measurement of measurements) {
                const values = this.sampled(this.series.get(key)?.[measurement] ?? null, this.levels.get(key)?.[measurement] ?? null, start, end, rate);
                if (values.length > 0) metrics.push({ measurement, tags: { serviceId: instance.serviceId }, values });
            }
        }

        return {
            metrics,
            ...(v.volumes === true
                ? {
                      environment: {
                          volumeInstances: connection(
                              this.volumes.filter((volume) => volume.environmentId === environment.id),
                              first(document, 'volumeInstances', {}, 50),
                              null,
                              (volume) => ({ serviceId: volume.serviceId, mountPath: volume.mountPath, sizeMB: volume.sizeMB, currentSizeMB: volume.currentSizeMB }),
                          ),
                      },
                  }
                : {}),
        };
    }

    /** Samples in [start, end]: those set by hand, averaged per `rate` seconds, or the level at every multiple of `rate`. */
    private sampled(points: [number, number][] | null, level: number | null, start: number, end: number, rate: number): { ts: number; value: number }[] {
        if (points !== null) {
            const buckets = new Map<number, number[]>();
            for (const [ts, value] of points) {
                if (ts < start || ts > end) continue;
                const bucket = Math.floor(ts / rate) * rate;
                buckets.set(bucket, [...(buckets.get(bucket) ?? []), value]);
            }

            return [...buckets]
                .sort(([a], [b]) => a - b)
                .map(([ts, values]) => ({ ts, value: values.reduce((sum, value) => sum + value, 0) / values.length }));
        }
        if (level === null) return [];
        const values: { ts: number; value: number }[] = [];
        for (let ts = Math.ceil(start / rate) * rate; ts <= end; ts += rate) values.push({ ts, value: level });

        return values;
    }

    /** The workspace's usage, summed by what the document groups by (tags it doesn't group by are null). */
    private usageAnswer(document: string, workspaceId: string, token: string): Json {
        this.reachable(workspaceId, token, 'usage');
        const groupBy = listIn(document, 'groupBy');
        const measurements = listIn(document, 'measurements');
        const tagged = (entry: FakeRailwayUsage) => ({
            projectId: groupBy.includes('PROJECT_ID') ? entry.projectId : null,
            environmentId: groupBy.includes('ENVIRONMENT_ID') && !this.usageWithoutEnvironments ? entry.environmentId : null,
            serviceId: groupBy.includes('SERVICE_ID') ? entry.serviceId : null,
        });
        const sums = new Map<string, { measurement: string; value: number; tags: Json }>();
        for (const entry of this.usages.get(workspaceId) ?? []) {
            if (!measurements.includes(entry.measurement)) continue;
            const tags = tagged(entry);
            const key = JSON.stringify([entry.measurement, tags]);
            const sum = sums.get(key) ?? { measurement: entry.measurement, value: 0, tags };
            sum.value += entry.value;
            sums.set(key, sum);
        }

        return [...sums.values()];
    }

    private estimateAnswer(document: string, workspaceId: string, token: string): Json {
        this.reachable(workspaceId, token, 'estimatedUsage');
        const measurements = listIn(document, 'measurements');

        return (this.estimates.get(workspaceId) ?? []).filter((estimate) => measurements.includes(estimate.measurement)).map((estimate) => ({ ...estimate }));
    }

    private billAnswer(workspaceId: string, token: string): Json {
        this.reachable(workspaceId, token, 'workspace');
        if (!(this.admins.get(token) ?? []).includes(workspaceId)) throw new Refused(['workspace', 'customer']);
        const bill = this.bills.get(workspaceId) ?? { currentUsage: 0, start: '2026-11-20T00:00:00.000Z', end: '2026-12-20T00:00:00.000Z' };

        return { customer: { currentUsage: bill.currentUsage, billingPeriod: { start: bill.start, end: bill.end } } };
    }

    /** A service's deployments in an environment of a project, newest first, `first` at most. */
    private deploymentsAnswer(document: string, v: Json, token: string): Json {
        const environment = this.environments.get(String(v.environmentId ?? ''));
        const project = environment === undefined ? undefined : this.projects.get(environment.projectId);
        if (environment === undefined || project === undefined || project.id !== v.projectId || !this.reach(token).includes(project.workspaceId) || environment.restricted) {
            throw new Refused(['deployments']);
        }

        return connection(this.deploymentsOf(String(v.serviceId ?? ''), environment.id), first(document, 'deployments', v, 10), null, (deployment) => ({
            id: deployment.id,
            serviceId: deployment.serviceId,
            environmentId: deployment.environmentId,
            status: deployment.status,
            createdAt: deployment.createdAt,
            statusUpdatedAt: deployment.createdAt,
            canRedeploy: deployment.canRedeploy,
            canRollback: deployment.canRollback,
            deploymentStopped: deployment.stopped,
            meta: deployment.meta,
        }));
    }

    /** The newest `limit` lines of a log, oldest first. */
    private logsAnswer(deployment: FakeRailwayDeployment, kind: 'build' | 'deploy', limit: unknown): Json {
        const lines = this.logs.get(deployment.id)?.[kind] ?? [];
        const most = Number.isInteger(limit) && Number(limit) > 0 ? Number(limit) : 500;

        return lines.slice(-most).map((line) => ({ ...line }));
    }

    /** A deployment Railway doesn't have is "Deployment not found"; one the token can't reach "Not Authorized". */
    private reachableDeployment(id: string, token: string, field: string): FakeRailwayDeployment {
        const deployment = this.deployments.get(id);
        if (deployment === undefined) throw new Missing('Deployment not found', [field]);
        this.reachableInstance(deployment.serviceId, deployment.environmentId, token, field);

        return deployment;
    }

    /** A service instance the token can reach. */
    private reachableInstance(serviceId: string, environmentId: string, token: string, field: string): FakeRailwayInstance {
        const environment = this.environments.get(environmentId);
        const project = environment === undefined ? undefined : this.projects.get(environment.projectId);
        if (environment === undefined || project === undefined || !this.reach(token).includes(project.workspaceId) || environment.restricted) throw new Refused([field]);
        const instance = this.instances.get(environmentId + ':' + serviceId);
        if (instance === undefined) throw new Missing('Service instance not found', [field]);

        return instance;
    }

    /** A project with one environment (`production` unless named), in a workspace the token reaches. */
    private projectCreate(document: string, input: Json, token: string): Json {
        const workspaceId = String(input.workspaceId ?? '');
        this.reachable(workspaceId, token, 'projectCreate');
        const projectId = this.nextId('prj-new');
        const environmentId = this.nextId('env-new');
        const name = typeof input.name === 'string' && input.name !== '' ? input.name : 'project';
        this.project(projectId, name, workspaceId).environment(environmentId, projectId, typeof input.defaultEnvironmentName === 'string' ? input.defaultEnvironmentName : 'production');

        return {
            id: projectId,
            name,
            workspaceId,
            baseEnvironmentId: environmentId,
            environments: connection(this.environmentsOf(projectId), first(document, 'environments', {}, 10), null, (environment) => ({ id: environment.id, name: environment.name })),
        };
    }

    /** A service in a project; with an environment and a source, a QUEUED deployment there. */
    private serviceCreate(input: Json, token: string): Json {
        const project = this.projects.get(String(input.projectId ?? ''));
        if (project === undefined) throw new Missing('Project not found', ['serviceCreate']);
        if (!this.reach(token).includes(project.workspaceId)) throw new Refused(['serviceCreate']);
        const environmentId = typeof input.environmentId === 'string' ? input.environmentId : null;
        const environment = environmentId === null ? null : this.environments.get(environmentId);
        if (environment === undefined || (environment !== null && environment.projectId !== project.id)) throw new Missing('Environment not found', ['serviceCreate']);
        if (environment?.restricted) throw new Refused(['serviceCreate']);
        const source = objectIn(input.source);
        const repo = typeof source.repo === 'string' ? source.repo : null;
        const image = typeof source.image === 'string' ? source.image : null;
        if (repo !== null && this.hiddenRepos.has(repo)) {
            throw new Missing(`Failed to fetch GitHub repo ${repo}. Make sure the Railway GitHub app is installed and has access to it`, ['serviceCreate']);
        }

        const id = this.nextId('svc-new');
        const name = typeof input.name === 'string' && input.name !== '' ? input.name : id;
        this.service(id, project.id, name);
        for (const target of environment === null ? this.environmentsOf(project.id) : [environment]) {
            this.instance(id, target.id, { source: image === null && repo === null ? null : { image, repo } });
            if (environment !== null && (image !== null || repo !== null)) {
                this.deploy(id, target.id, 'QUEUED', { meta: repo !== null ? { branch: typeof input.branch === 'string' ? input.branch : 'main' } : { image } });
            }
        }

        return { id, name, projectId: project.id };
    }

    /** Keeps the deploy until finishTemplates(): its services aren't in the answer, as at Railway. */
    private templateDeploy(input: Json, token: string): Json {
        const template = [...this.templates.values()].find((candidate) => candidate.id === input.templateId);
        if (template === undefined) throw new Missing('Template not found', ['templateDeployV2']);
        if (input.serializedConfig === null || typeof input.serializedConfig !== 'object') throw new Invalid('Variable "$input" got invalid value: serializedConfig is required.');
        const environment = this.environments.get(String(input.environmentId ?? ''));
        const project = environment === undefined ? undefined : this.projects.get(environment.projectId);
        if (environment === undefined || project === undefined || project.id !== input.projectId) throw new Missing('Environment not found', ['templateDeployV2']);
        if (!this.reach(token).includes(project.workspaceId) || environment.restricted) throw new Refused(['templateDeployV2']);
        const workflowId = this.nextId('wf');
        this.deploying.push({ templateId: template.id, projectId: project.id, environmentId: environment.id, serializedConfig: structuredClone(input.serializedConfig), workflowId });

        return { projectId: project.id, workflowId };
    }

    private nextId(prefix: string): string {
        const n = (this.made.get(prefix) ?? 0) + 1;
        this.made.set(prefix, n);

        return `${prefix}-${n}`;
    }

    /** A workspace Railway doesn't have is "Workspace not found"; one the token can't reach "Not Authorized". */
    private reachable(workspaceId: string, token: string, field: string): void {
        if (!this.workspaces.has(workspaceId)) throw new Missing('Workspace not found', [field]);
        if (!this.reach(token).includes(workspaceId)) throw new Refused([field]);
    }

    private environmentsOf(projectId: string): FakeRailwayEnvironment[] {
        return [...this.environments.values()].filter((environment) => environment.projectId === projectId);
    }

    private reach(token: string): string[] {
        return (this.tokens.get(token) ?? []).filter((id) => this.workspaces.has(id));
    }

    private notAuthorized(path: (string | number)[]): FakeResponse {
        return this.error('Not Authorized', path);
    }

    private error(message: string, path: (string | number)[]): FakeResponse {
        return Http.response(
            { errors: [{ message, locations: [{ line: 2, column: 5 }], path, extensions: { code: 'INTERNAL_SERVER_ERROR' }, traceId: this.trace() }], data: null },
            200,
            this.limitHeaders(),
        );
    }

    private limitHeaders(): Record<string, string> {
        return { 'X-RateLimit-Limit': '1000', 'X-RateLimit-Remaining': String(this.remaining), 'X-RateLimit-Reset': '2026-12-05T13:00:00.000Z' };
    }

    private trace(): string {
        return String(8_000_000_000_000_000 + this.nextTrace++);
    }
}

class Refused extends Error {
    constructor(readonly path: (string | number)[]) {
        super('Not Authorized');
    }
}

class Missing extends Error {
    constructor(
        message: string,
        readonly path: (string | number)[],
    ) {
        super(message);
    }
}

class Invalid extends Error {}

/** The field's `first:` in the document, a literal or a variable. */
function first(document: string, field: string, variables: Json, fallback: number): number {
    const found = new RegExp('\\b' + field + '\\s*\\([^)]*\\bfirst:\\s*(\\$?\\w+)').exec(document)?.[1];
    if (found === undefined) return fallback;
    const value = found.startsWith('$') ? variables[found.slice(1)] : found;

    return Number.isInteger(Number(value)) && Number(value) > 0 ? Number(value) : fallback;
}

/** A Relay connection of `list` from after the cursor, `size` at most. Cursors are `cursor:{index}`. */
function connection<T>(list: T[], size: number, after: unknown, node: (item: T) => Json): Json {
    const start = typeof after === 'string' && /^cursor:\d+$/.test(after) ? Number(after.slice(7)) + 1 : 0;
    const page = list.slice(start, start + size);
    const end = start + page.length - 1;

    return {
        edges: page.map((item, i) => ({ node: node(item), cursor: 'cursor:' + (start + i) })),
        pageInfo: { hasNextPage: start + page.length < list.length, endCursor: page.length === 0 ? null : 'cursor:' + end },
    };
}

/** The enum values of a list argument written in the document (`measurements: [CPU_USAGE, ...]`). */
function listIn(document: string, argument: string): string[] {
    const list = new RegExp('\\b' + argument + ':\\s*\\[([^\\]]*)\\]').exec(document)?.[1];

    return list === undefined ? [] : list.split(/[\s,]+/).filter((value) => value !== '');
}

/** An input object from the variables, or an empty one. */
function objectIn(value: unknown): Json {
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

/** The first field the document reads, for the path of a refusal. */
function firstField(document: string): (string | number)[] {
    const field = /\{\s*(\w+)/.exec(document.replace(/#[^\n]*/g, ''))?.[1];

    return field === undefined ? [] : [field];
}
