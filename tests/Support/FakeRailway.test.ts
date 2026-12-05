import { describe, expect, test } from 'vitest';
import { ConnectionException, Http } from '@/server/httpClient';
import {
    RailwayBilling,
    RailwayEnvironmentDetail,
    RailwayEstimatedUsage,
    RailwayProjectDetail,
    RailwayProjects,
    RailwayServiceMetrics,
    RailwayTokenContext,
    RailwayUsage,
} from '@/server/support/Integrations/Railway/RailwayQueries';
import { FakeRailway } from './FakeRailway';

const URL = 'https://backboard.railway.com/graphql/v2';
const gql = (query: string, variables: Record<string, unknown> = {}, token: string = FakeRailway.TOKEN) => Http.withToken(token).post(URL, { query, variables });

describe('FakeRailway', () => {
    test('a workspace token sees its workspace, an account token both', async () => {
        const railway = FakeRailway.install();

        expect((await gql(RailwayTokenContext)).json('data.apiToken.workspaces')).toEqual([{ id: 'ws-acme', name: 'Acme' }]);
        expect((await gql(RailwayTokenContext, {}, FakeRailway.ACCOUNT_TOKEN)).json('data.apiToken.workspaces')).toEqual([
            { id: 'ws-acme', name: 'Acme' },
            { id: 'ws-side', name: 'Side projects' },
        ]);
        expect(railway.calls.map((call) => [call.operation, call.token])).toEqual([
            ['RailwayTokenContext', FakeRailway.TOKEN],
            ['RailwayTokenContext', FakeRailway.ACCOUNT_TOKEN],
        ]);
    });

    test('a token it doesn’t know, or a workspace the token can’t reach, is a 200 with Not Authorized', async () => {
        FakeRailway.install();

        for (const response of [await gql(RailwayTokenContext, {}, FakeRailway.PROJECT_TOKEN), await gql(RailwayProjects, { workspaceId: 'ws-side' })]) {
            expect(response.status()).toBe(200);
            expect(response.json('data')).toBeNull();
            expect(response.json('errors.0.message')).toBe('Not Authorized');
            expect(response.json('errors.0.extensions.code')).toBe('INTERNAL_SERVER_ERROR');
            expect(response.json('errors.0.traceId')).toMatch(/^\d+$/);
        }
    });

    test('lists a workspace’s projects with their environments, a page at a time', async () => {
        const railway = FakeRailway.install().manyProjects(50);

        const first = await gql(RailwayProjects, { workspaceId: 'ws-acme', after: null });
        expect(first.json('data.projects.edges')).toHaveLength(50);
        expect(first.json('data.projects.edges.0.node')).toEqual({
            id: 'prj-shop',
            name: 'shop',
            environments: {
                edges: [
                    { node: { id: 'env-shop-prod', name: 'production', isEphemeral: false, canAccess: true }, cursor: 'cursor:0' },
                    { node: { id: 'env-shop-pr', name: 'shop-pr-12', isEphemeral: true, canAccess: true }, cursor: 'cursor:1' },
                ],
                pageInfo: { hasNextPage: false, endCursor: 'cursor:1' },
            },
        });
        expect(first.json('data.projects.edges.1.node.environments.edges.1.node.canAccess')).toBe(false);
        expect(first.json('data.projects.pageInfo')).toEqual({ hasNextPage: true, endCursor: 'cursor:49' });

        const second = await gql(RailwayProjects, { workspaceId: 'ws-acme', after: 'cursor:49' });
        expect(second.json('data.projects.edges.*.node.id')).toEqual(['prj-bulk-049', 'prj-bulk-050']);
        expect(second.json('data.projects.pageInfo.hasNextPage')).toBe(false);
        expect(railway.calls[1].variables).toEqual({ workspaceId: 'ws-acme', after: 'cursor:49' });
    });

    test('a project read is refused whole when one of its environments is restricted', async () => {
        const railway = FakeRailway.install();

        const shop = await gql(RailwayProjectDetail, { projectId: 'prj-shop' });
        expect(shop.json('data.project.services.edges')).toHaveLength(5);
        expect(shop.json('data.project.environments.edges.0.node.serviceInstances.edges.0.node')).toEqual({
            serviceId: 'svc-web',
            serviceName: 'web',
            environmentId: 'env-shop-prod',
            region: 'europe-west4',
            numReplicas: 2,
            source: { image: null, repo: 'acme/shop' },
            latestDeployment: { id: 'dep-1', status: 'SUCCESS', createdAt: '2026-12-01T10:01:00.000Z', deploymentStopped: false, canRedeploy: true, canRollback: true },
            domains: { serviceDomains: [{ domain: 'web-production.up.railway.app' }], customDomains: [{ domain: 'shop.example.com' }] },
        });

        const blog = await gql(RailwayProjectDetail, { projectId: 'prj-blog' });
        expect(blog.json('data')).toBeNull();
        expect(blog.json('errors.0')).toMatchObject({ message: 'Not Authorized', path: ['project', 'environments', 'edges', 1, 'node', 'serviceInstances'] });

        expect((await gql(RailwayEnvironmentDetail, { projectId: 'prj-blog', environmentId: 'env-blog-prod' })).json('data.environment.serviceInstances.edges')).toHaveLength(2);
        expect((await gql(RailwayEnvironmentDetail, { projectId: 'prj-blog', environmentId: 'env-blog-staging' })).json('errors.0.message')).toBe('Not Authorized');
        expect((await gql(RailwayProjectDetail, { projectId: 'prj-nope' })).json('errors.0.message')).toBe('Project not found');

        railway.restrict('env-blog-staging', false);
        expect((await gql(RailwayProjectDetail, { projectId: 'prj-blog' })).json('data.project.environments.edges')).toHaveLength(2);
    });

    test('state changes show in the next answer', async () => {
        const railway = FakeRailway.install();
        railway.deploy('svc-api', 'env-shop-prod', 'SUCCESS', { id: 'dep-fixed' });
        railway.revoke(FakeRailway.ACCOUNT_TOKEN);

        const node = (await gql(RailwayEnvironmentDetail, { projectId: 'prj-shop', environmentId: 'env-shop-prod' })).json('data.environment.serviceInstances.edges.1.node');
        expect(node.latestDeployment).toMatchObject({ id: 'dep-fixed', status: 'SUCCESS' });
        expect(railway.deployments.get('dep-fixed')!.serviceId).toBe('svc-api');
        expect((await gql(RailwayTokenContext, {}, FakeRailway.ACCOUNT_TOKEN)).json('errors.0.message')).toBe('Not Authorized');
    });

    test('fails the next call of an operation, and answers rate limits like Railway', async () => {
        const railway = FakeRailway.install();
        railway.failNext('RailwayTokenContext', 429).failNext('RailwayTokenContext', 503, { errors: [{ message: 'busy' }] });

        const limited = await gql(RailwayTokenContext);
        expect(limited.status()).toBe(429);
        expect(limited.header('Retry-After')).toBe('1');
        expect(limited.header('X-RateLimit-Reset')).toBe('2026-12-05T13:00:00.000Z');
        expect((await gql(RailwayTokenContext)).json('errors.0.message')).toBe('busy');
        const ok = await gql(RailwayTokenContext);
        expect(ok.status()).toBe(200);
        expect(ok.header('X-RateLimit-Remaining')).toBe('997');

        railway.failNext('RailwayProjects', 0);
        await expect(gql(RailwayProjects, { workspaceId: 'ws-acme' })).rejects.toBeInstanceOf(ConnectionException);
    });

    test('an operation it doesn’t know is a validation error, and other paths are not found', async () => {
        FakeRailway.install();

        const unknown = await gql('query RailwayNope { me { id } }');
        expect(unknown.status()).toBe(400);
        expect(unknown.json('errors.0.extensions.code')).toBe('GRAPHQL_VALIDATION_FAILED');
        expect((await Http.withToken(FakeRailway.TOKEN).post('https://backboard.railway.com/graphql', { query: RailwayTokenContext })).status()).toBe(404);
    });

    test('answers metrics for an environment’s services at the sample rate asked for, between the dates asked for', async () => {
        const railway = FakeRailway.install();
        const window = { projectId: 'prj-shop', environmentId: 'env-shop-prod', startDate: '2026-12-05T21:00:00Z', endDate: '2026-12-05T21:04:00Z', sampleRateSeconds: 60 };

        const all = (await gql(RailwayServiceMetrics, window)).json('data');
        expect(all.environment).toBeUndefined();
        const web = all.metrics.filter((result: { tags: { serviceId: string } }) => result.tags.serviceId === 'svc-web');
        expect(web.map((result: { measurement: string }) => result.measurement)).toEqual(['CPU_USAGE', 'CPU_LIMIT', 'MEMORY_USAGE_GB', 'MEMORY_LIMIT_GB', 'NETWORK_RX_GB', 'NETWORK_TX_GB']);
        const start = Date.parse(window.startDate) / 1000;
        expect(web[0].values).toEqual([0, 60, 120, 180, 240].map((s) => ({ ts: start + s, value: 0.25 })));
        expect(new Set(all.metrics.map((result: { tags: { serviceId: string } }) => result.tags.serviceId))).toEqual(new Set(['svc-web', 'svc-api', 'svc-db']));

        railway.samples('svc-web', 'env-shop-prod', 'CPU_USAGE', [
            [start + 10, 0.5],
            [start + 20, 1.5],
            [start + 70, 2],
            [start + 900, 9],
        ]);
        const one = (await gql(RailwayServiceMetrics, { ...window, serviceId: 'svc-web', sampleRateSeconds: 30, volumes: true })).json('data');
        expect(one.metrics.map((result: { tags: { serviceId: string } }) => result.tags.serviceId)).toEqual(Array(6).fill('svc-web'));
        expect(one.metrics[0].values).toEqual([
            { ts: start, value: 1 },
            { ts: start + 60, value: 2 },
        ]);
        expect(one.environment.volumeInstances.edges.map((edge: { node: unknown }) => edge.node)).toEqual([
            { serviceId: 'svc-db', mountPath: '/var/lib/postgresql/data', sizeMB: 5000, currentSizeMB: 812.5 },
        ]);
        expect(railway.calls[1].variables).toMatchObject({ serviceId: 'svc-web', sampleRateSeconds: 30, volumes: true });

        railway.noMetrics('svc-web', 'env-shop-prod');
        expect((await gql(RailwayServiceMetrics, { ...window, serviceId: 'svc-web' })).json('data.metrics')).toEqual([]);
        expect((await gql(RailwayServiceMetrics, { ...window, projectId: 'prj-blog', environmentId: 'env-blog-staging' })).json('errors.0')).toMatchObject({ message: 'Not Authorized', path: ['metrics'] });
        expect((await gql(RailwayServiceMetrics, { ...window, projectId: 'prj-lab', environmentId: 'env-lab-prod' })).json('errors.0.message')).toBe('Not Authorized');
    });

    test('answers usage summed by what the document groups by, and estimates per project', async () => {
        const railway = FakeRailway.install();

        const usage = (await gql(RailwayUsage, { workspaceId: 'ws-acme' })).json('data.usage');
        expect(usage).toContainEqual({ measurement: 'CPU_USAGE', value: 4320, tags: { projectId: 'prj-shop', environmentId: 'env-shop-prod', serviceId: 'svc-web' } });
        expect(usage).toContainEqual({ measurement: 'BACKUP_USAGE_GB', value: 43200, tags: { projectId: 'prj-blog', environmentId: null, serviceId: null } });
        expect(usage).toHaveLength(14);

        railway.usageWithoutEnvironments = true;
        const merged = (await gql(RailwayUsage, { workspaceId: 'ws-acme' })).json('data.usage');
        expect(merged).toContainEqual({ measurement: 'CPU_USAGE', value: 4536, tags: { projectId: 'prj-shop', environmentId: null, serviceId: 'svc-web' } });

        expect((await gql(RailwayEstimatedUsage, { workspaceId: 'ws-acme' })).json('data.estimatedUsage')).toContainEqual({ projectId: 'prj-blog', measurement: 'DISK_USAGE_GB', estimatedValue: 432000 });
        expect((await gql(RailwayUsage, { workspaceId: 'ws-side' })).json('errors.0')).toMatchObject({ message: 'Not Authorized', path: ['usage'] });
        expect((await gql(RailwayEstimatedUsage, { workspaceId: 'ws-nope' })).json('errors.0.message')).toBe('Workspace not found');
    });

    test('only an admin’s token reads the bill', async () => {
        const railway = FakeRailway.install();

        expect((await gql(RailwayBilling, { workspaceId: 'ws-acme' }, FakeRailway.ACCOUNT_TOKEN)).json('data.workspace.customer')).toEqual({
            currentUsage: 26.12,
            billingPeriod: { start: '2026-11-20T00:00:00.000Z', end: '2026-12-20T00:00:00.000Z' },
        });
        const refused = await gql(RailwayBilling, { workspaceId: 'ws-acme' });
        expect(refused.json('data')).toBeNull();
        expect(refused.json('errors.0')).toMatchObject({ message: 'Not Authorized', path: ['workspace', 'customer'] });

        railway.admin(FakeRailway.TOKEN, ['ws-acme']).bill('ws-acme', 3.5);
        expect((await gql(RailwayBilling, { workspaceId: 'ws-acme' })).json('data.workspace.customer.currentUsage')).toBe(3.5);
    });

    test('requests sent together arrive together, so tests can see how many ran at once', async () => {
        const railway = FakeRailway.install();

        await Promise.all([1, 2, 3].map(() => gql(RailwayTokenContext)));

        expect(railway.maxInFlight).toBe(3);
    });
});
