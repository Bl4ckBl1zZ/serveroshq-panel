/**
 * What holds for every Railway route: only people who manage machines in the workspace get
 * through, an account Railway stopped taking asks Railway nothing, a change Railway failed is
 * never sent twice, and the token never leaves the server.
 */
import { beforeEach, describe, expect, test } from 'vitest';
import { db } from '@/server/db';
import { ImportRailwayTemplate } from '@/server/jobs/ImportRailwayTemplate';
import { RefreshRailwayService } from '@/server/jobs/RefreshRailwayService';
import { app } from '@/server/laravel/container';
import { Activity } from '@/server/models/Activity';
import { ExternalService } from '@/server/models/ExternalService';
import { Integration } from '@/server/models/Integration';
import { RailwayService } from '@/server/models/RailwayService';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Queue } from '@/server/queue';
import { RAILWAY_ACTIONS } from '@/server/support/Integrations/Railway/RailwayActions';
import { UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, travelTo, type TestResponse } from '@tests/harness';
import { FakeRailway } from '@tests/Support/FakeRailway';
import { withDeferred } from './devnet.helpers';
import { FAILING, ownerOf, rwAccount, rwImported, rwPartial, UNAVAILABLE } from './railway.helpers';

beforeEach(() => {
    app.instance('sleep', { usleep: () => undefined });
    travelTo('2026-12-05T21:10:00Z');
    Queue.fake();
});

interface Setup {
    railway: FakeRailway;
    workspace: Workspace;
    owner: User;
    integration: Integration;
    /** web (production), with a deploy building, and API. */
    web: ExternalService;
    api: ExternalService;
    building: string;
}

async function setup(): Promise<Setup> {
    const railway = FakeRailway.install();
    const workspace = await WorkspaceFactory.new().create();
    const integration = await rwAccount(workspace);
    const web = (await rwImported(railway, integration, 'svc-web', 'env-shop-prod')).service;
    const api = (await rwImported(railway, integration, 'svc-api', 'env-shop-prod')).service;

    return { railway, workspace, owner: await ownerOf(workspace), integration, web, api, building: railway.deploy('svc-web', 'env-shop-prod', 'BUILDING') };
}

type Route = (s: Setup, at: Workspace, as: ReturnType<typeof actingAs>) => Promise<TestResponse>;

const account = (s: Setup, at: Workspace, path = ''): string => at.url(`/integrations/${s.integration.id}${path}`);
const service = (at: Workspace, external: ExternalService, path: string): string => at.url(`/external-services/${external.id}/railway${path}`);
const MAKE = { project_id: 'prj-shop', environment_id: 'env-shop-prod', name: 'mailer', source: 'image', image: 'nginx:1.27' };

const make = (body: Record<string, unknown>): Route => (s, at, as) => as.post(account(s, at, '/railway/services'), body);
const resize = (body: Record<string, unknown>): Route => (s, at, as) => as.put(service(at, s.web, '/resources'), body);
const act = (action: string): Route => (s, at, as) => as.post(service(at, s.web, '/actions'), { action, deployment_id: action === 'cancel' ? s.building : 'dep-1' });
const addDomain: Route = (s, at, as) => as.post(service(at, s.api, '/domain'));
const remove: Route = (s, at, as) => as.delete(service(at, s.api, ''), { confirm: 'API' });
const readLog: Route = (s, at, as) => as.getJson(service(at, s.web, '/deployments/dep-1/logs?kind=deploy'));
const importDb: Route = (s, at, as) => as.post(account(s, at, '/railway/import'), { services: [{ environment_id: 'env-shop-prod', service_id: 'svc-db' }] });

/** Every Railway route that asks Railway, with the key its refusal comes under. */
const CHANGES: [string, Route, string][] = [
    ['import', importDb, 'services'],
    ['make a service', make(MAKE), 'railway'],
    ...RAILWAY_ACTIONS.map((action): [string, Route, string] => [action, act(action), 'railway']),
    ['resize', resize({ vcpus: 2 }), 'railway'],
    ['read a log', readLog, 'error'],
    ['add a domain', addDomain, 'railway'],
    ['delete at Railway', remove, 'railway'],
];

/** ...and the account's own pages. */
const ROUTES: [string, Route][] = [
    ['open the account page', (s, at, as) => as.get(account(s, at))],
    ['check the account again', (s, at, as) => as.post(account(s, at, '/check'))],
    ...CHANGES.map(([name, route]): [string, Route] => [name, route]),
];

describe('who can', () => {
    test.each([['connect Railway', ((_, at, as) => as.post(at.url('/integrations/connect/railway'), { credentials: { token: FakeRailway.TOKEN } })) as Route], ...ROUTES])(
        'a viewer can’t %s, and Railway isn’t asked',
        async (_, route) => {
            const s = await setup();
            const viewer = await UserFactory.new().create();
            await s.workspace.members().attach(viewer, { role: 'viewer' });

            (await route(s, s.workspace, actingAs(viewer))).assertForbidden();

            expect(s.railway.calls).toEqual([]);
            expect(await Integration.query().count()).toBe(1);
        },
    );

    test.each(ROUTES)('another workspace can’t %s: it isn’t found', async (_, route) => {
        const s = await setup();
        const other = await WorkspaceFactory.new().create();

        (await route(s, other, actingAs(await ownerOf(other)))).assertNotFound();

        expect(s.railway.calls).toEqual([]);
    });

    test.each(CHANGES)('%s isn’t found for an account that isn’t Railway, or a service not imported from it', async (_, route) => {
        const s = await setup();
        const tailscale = await s.workspace.integrations().create({ provider: 'tailscale', label: 'Tailnet', credentials: { token: 'tskey-api-x' }, fingerprint: 'tailnet', meta: {}, status: Integration.CONNECTED });
        const bucket = await ExternalService.forceCreate({ workspace_id: s.workspace.id, name: 'Bucket', kind: 'storage' });

        (await route({ ...s, integration: tailscale, web: bucket, api: bucket }, s.workspace, actingAs(s.owner))).assertNotFound();

        expect(s.railway.calls).toEqual([]);
    });

    test.each(CHANGES)('%s is refused before Railway is asked once Railway stopped taking the token', async (_, route, key) => {
        const s = await setup();
        await s.integration.forceFill({ status: Integration.FAILING }).save();

        const response = await route(s, s.workspace, actingAs(s.owner));

        if (key === 'error') response.assertStatus(422).assertJsonPath('error', FAILING);
        else response.assertSessionHasErrors({ [key]: FAILING });
        expect(s.railway.calls).toEqual([]);
        Queue.assertNotPushed(RefreshRailwayService);
    });
});

describe('a change Railway failed', () => {
    test.each<[string, Route, string]>([
        ...RAILWAY_ACTIONS.map((action): [string, Route, string] => [action, act(action), { restart: 'RailwayRestartDeployment', redeploy: 'RailwayRedeployService', deploy_latest: 'RailwayDeployLatest', stop: 'RailwayStopDeployment', rollback: 'RailwayRollbackDeployment', cancel: 'RailwayCancelDeployment' }[action]]),
        ['resize', resize({ vcpus: 2 }), 'RailwaySetLimits'],
        ['change the replicas', resize({ replicas: 3 }), 'RailwaySetReplicas'],
        ['make a service', make(MAKE), 'RailwayServiceCreate'],
        ['make a project', make({ ...MAKE, project_id: null, environment_id: null, new_project: 'Mail' }), 'RailwayProjectCreate'],
        ['make a database', make({ ...MAKE, source: 'template', template: 'postgres' }), 'RailwayTemplateDeploy'],
        ['add a domain', addDomain, 'RailwayServiceDomainCreate'],
        ['delete at Railway', remove, 'RailwayServiceDelete'],
    ])('%s is sent once, says why, and changes nothing here', async (_, route, mutation) => {
        const s = await setup();
        s.railway.failNext(mutation, 500);

        (await route(s, s.workspace, actingAs(s.owner))).assertSessionHasErrors({ railway: UNAVAILABLE });

        expect(s.railway.operations().filter((operation) => operation === mutation)).toHaveLength(1);
        expect(await ExternalService.query().count()).toBe(2);
        expect(await Activity.query().where('action', 'like', '%railway%').count()).toBe(0);
        Queue.assertNotPushed(RefreshRailwayService);
        Queue.assertNotPushed(ImportRailwayTemplate);
    });
});

test('the token never reaches a page, a prop, a JSON answer, the activity log, a queued job or the database in the clear', async () => {
    const s = await setup();
    const as = () => actingAs(s.owner);
    s.railway.log('dep-1', 'deploy', ['ready']);
    (await as().post(s.workspace.url('/integrations/connect/railway'), { credentials: { token: FakeRailway.ACCOUNT_TOKEN } })).assertSessionHasNoErrors();
    for (const route of [act('restart'), resize({ replicas: 3 }), addDomain, make(MAKE), make({ ...MAKE, name: 'db', source: 'template', template: 'postgres' })]) {
        (await route(s, s.workspace, as())).assertSessionHasNoErrors();
    }

    const texts: string[] = [];
    for (const url of [s.workspace.url('/integrations'), account(s, s.workspace), s.workspace.url('/services'), s.workspace.url(`/external-services/${s.web.id}`), `${s.workspace.url()}/`]) {
        const page = (await as().get(url)).assertOk();
        texts.push(page.getContent(), JSON.stringify(await withDeferred(s.owner, url, page)));
    }
    texts.push(
        JSON.stringify(await rwPartial(s.owner, s.workspace.url(`/external-services/${s.web.id}`), ['railwayHistory'])),
        (await readLog(s, s.workspace, as())).assertOk().getContent(),
        JSON.stringify(await Activity.query().get()),
        JSON.stringify(await Integration.query().get()),
        JSON.stringify(await ExternalService.query().get()),
        JSON.stringify(await RailwayService.query().get()),
        JSON.stringify([...Queue.pushed(ImportRailwayTemplate), ...Queue.pushed(RefreshRailwayService)]),
        JSON.stringify(await db().selectFrom('integrations').select('credentials').execute()),
    );

    expect(texts.join('\n')).toContain('Railway');
    for (const text of texts) for (const token of [FakeRailway.TOKEN, FakeRailway.ACCOUNT_TOKEN]) expect(text).not.toContain(token);
});
