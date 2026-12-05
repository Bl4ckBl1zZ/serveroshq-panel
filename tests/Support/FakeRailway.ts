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
}

export interface FakeRailwayCall {
    operation: string;
    variables: Json;
    token: string | null;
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

    /** token → the workspaces it reaches. */
    tokens = new Map<string, string[]>();

    workspaces = new Map<string, FakeRailwayWorkspace>();

    projects = new Map<string, FakeRailwayProject>();

    environments = new Map<string, FakeRailwayEnvironment>();

    services = new Map<string, FakeRailwayService>();

    /** By `environmentId:serviceId`. */
    instances = new Map<string, FakeRailwayInstance>();

    deployments = new Map<string, FakeRailwayDeployment>();

    calls: FakeRailwayCall[] = [];

    /** The most requests that were waiting for an answer at once. */
    maxInFlight = 0;

    /** Requests left this hour, sent back in X-RateLimit-Remaining. */
    remaining = 1000;

    private inFlight = 0;

    private failures: Record<string, Failure[]> = {};

    private nextDeployment = 1;

    private nextTrace = 1000;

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
            ...this.instances.get(key),
            ...overrides,
        });

        return this;
    }

    /** A new deployment that becomes the service's latest in the environment. Returns its id. */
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
            ...overrides,
        };
        this.deployments.set(deployment.id, deployment);
        this.instance(serviceId, environmentId, { latestDeploymentId: deployment.id });

        return deployment.id;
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

        return this;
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
            domains: {
                serviceDomains: instance.serviceDomains.map((domain) => ({ domain })),
                customDomains: instance.customDomains.map((domain) => ({ domain })),
            },
        };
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

/** The first field the document reads, for the path of a refusal. */
function firstField(document: string): (string | number)[] {
    const field = /\{\s*(\w+)/.exec(document.replace(/#[^\n]*/g, ''))?.[1];

    return field === undefined ? [] : [field];
}
