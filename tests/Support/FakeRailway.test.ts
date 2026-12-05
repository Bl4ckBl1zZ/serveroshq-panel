import { afterEach, describe, expect, test } from 'vitest';
import { ConnectionException, Http, resetHttpFakes } from '@/server/httpClient';
import { RailwayBilling, RailwayEnvironmentDetail, RailwayProjectDetail, RailwayProjects, RailwayRestartDeployment, RailwayTokenContext } from '@/server/support/Integrations/Railway/RailwayQueries';
import { FakeRailway } from './FakeRailway';

const URL = 'https://backboard.railway.com/graphql/v2';
const gql = (query: string, variables: Record<string, unknown> = {}, token: string = FakeRailway.TOKEN) => Http.withToken(token).post(URL, { query, variables });

afterEach(() => resetHttpFakes());

describe('FakeRailway', () => {
    test('answers by the operation’s name and records each call with its token', async () => {
        const railway = FakeRailway.install();

        expect((await gql(RailwayTokenContext)).json('data.apiToken.workspaces')).toEqual([{ id: 'ws-acme', name: 'Acme' }]);
        expect((await gql(RailwayTokenContext, {}, FakeRailway.ACCOUNT_TOKEN)).json('data.apiToken.workspaces.*.name')).toEqual(['Acme', 'Side projects']);
        expect((await gql(RailwayRestartDeployment, { id: 'dep-1' })).json()).toEqual({ data: { deploymentRestart: true } });
        expect(railway.calls.map((call) => [call.operation, call.token])).toEqual([
            ['RailwayTokenContext', FakeRailway.TOKEN],
            ['RailwayTokenContext', FakeRailway.ACCOUNT_TOKEN],
            ['RailwayRestartDeployment', FakeRailway.TOKEN],
        ]);
    });

    test('a token it doesn’t know, or something the token can’t reach, is a 200 with Not Authorized and no data', async () => {
        FakeRailway.install();

        for (const response of [
            await gql(RailwayTokenContext, {}, FakeRailway.PROJECT_TOKEN),
            await gql(RailwayProjects, { workspaceId: 'ws-side' }),
            await gql(RailwayRestartDeployment, { id: 'dep-6' }),
            await gql(RailwayBilling, { workspaceId: 'ws-acme' }),
        ]) {
            expect(response.status()).toBe(200);
            expect(response.json()).toMatchObject({ errors: [{ message: 'Not Authorized', extensions: { code: 'INTERNAL_SERVER_ERROR' } }], data: null });
        }
        expect((await gql(RailwayBilling, { workspaceId: 'ws-acme' }, FakeRailway.ACCOUNT_TOKEN)).json('data.workspace.customer')).toEqual({ currentUsage: 12.34, billingPeriod: FakeRailway.PERIOD });
        expect((await gql(RailwayProjectDetail, { projectId: 'prj-gone' })).json('errors.0.message')).toBe('Project not found');
        expect((await gql('query RailwayNope { nope }')).status()).toBe(400);
    });

    test('a project with a restricted environment is refused whole, and its open environments read one at a time', async () => {
        const railway = FakeRailway.install();

        const shop = await gql(RailwayProjectDetail, { projectId: 'prj-shop' });
        expect(shop.json('data.project.environments.edges.0.node.serviceInstances.edges.0.node')).toEqual({
            serviceId: 'svc-web',
            serviceName: 'web',
            environmentId: 'env-shop-prod',
            region: 'europe-west4',
            numReplicas: 2,
            source: { image: null, repo: 'acme/shop' },
            latestDeployment: { id: 'dep-1', status: 'SUCCESS', createdAt: '2026-12-01T10:01:00.000Z', deploymentStopped: false, canRedeploy: true, canRollback: true },
            activeDeployments: [{ id: 'dep-1', status: 'SUCCESS', createdAt: '2026-12-01T10:01:00.000Z', deploymentStopped: false }],
            domains: { serviceDomains: [{ domain: 'web-production.up.railway.app' }], customDomains: [{ domain: 'shop.example.com' }] },
        });

        expect((await gql(RailwayProjectDetail, { projectId: 'prj-blog' })).json()).toMatchObject({ errors: [{ message: 'Not Authorized' }], data: null });
        expect((await gql(RailwayEnvironmentDetail, { projectId: 'prj-blog', environmentId: 'env-blog-prod' })).json('data.environment.serviceInstances.edges.*.node.serviceName')).toEqual(['ghost']);

        // A newer deploy that failed is the latest, while the older one still serves.
        railway.deploy('svc-web', 'env-shop-prod', 'FAILED');
        const node = (await gql(RailwayProjectDetail, { projectId: 'prj-shop' })).json('data.project.environments.edges.0.node.serviceInstances.edges.0.node');
        expect([node.latestDeployment.status, node.activeDeployments.map((d: { id: string }) => d.id)]).toEqual(['FAILED', ['dep-1']]);
    });

    test('pages projects with Relay cursors', async () => {
        const railway = FakeRailway.install().moreProjects(1);
        railway.perPage = 2;

        const first = await gql(RailwayProjects, { workspaceId: 'ws-acme', after: null });
        expect(first.json('data.projects.edges.*.node.name')).toEqual(['shop', 'Blog']);
        expect(first.json('data.projects.pageInfo')).toEqual({ hasNextPage: true, endCursor: 'cursor:1' });
        expect(first.json('data.projects.edges.1.node.environments.edges.1.node')).toEqual({ id: 'env-blog-staging', name: 'staging', isEphemeral: false, canAccess: false });

        const second = await gql(RailwayProjects, { workspaceId: 'ws-acme', after: 'cursor:1' });
        expect(second.json('data.projects.edges.*.node.name')).toEqual(['Project 1']);
        expect(second.json('data.projects.pageInfo.hasNextPage')).toBe(false);
    });

    test('failNext answers the next call once: Railway’s 429 with Retry-After, a body given, or no connection', async () => {
        const railway = FakeRailway.install();
        railway.failNext('RailwayTokenContext', 429).failNext('RailwayTokenContext', 400, { errors: [{ message: 'Bad document' }] }).failNext('RailwayProjects', 0);

        const limited = await gql(RailwayTokenContext);
        expect([limited.status(), limited.header('Retry-After'), limited.json('errors.0.message')]).toEqual([429, '1', 'Rate limit exceeded']);
        expect((await gql(RailwayTokenContext)).json('errors.0.message')).toBe('Bad document');
        expect((await gql(RailwayTokenContext)).status()).toBe(200);
        await expect(gql(RailwayProjects, { workspaceId: 'ws-acme' })).rejects.toBeInstanceOf(ConnectionException);
        expect(railway.operations()).toEqual(['RailwayTokenContext', 'RailwayTokenContext', 'RailwayTokenContext', 'RailwayProjects']);
    });
});
