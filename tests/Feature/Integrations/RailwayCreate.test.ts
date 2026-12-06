/** Using Railway like a cloud provider: making services from an account's page, adding a Railway domain, and deleting a service at Railway. */
import { beforeEach, describe, expect, test } from 'vitest';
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
import { ActivityGroups } from '@/server/support/Activity/ActivityGroups';
import { ActivityLine } from '@/server/support/Activity/ActivityLine';
import { RailwayImport } from '@/server/support/Integrations/Railway/RailwayImport';
import { RailwayProvider } from '@/server/support/Integrations/Railway/RailwayProvider';
import { UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, travelTo, type TestResponse } from '@tests/harness';
import { FakeRailway } from '@tests/Support/FakeRailway';
import { NOT_AUTHORIZED, ownerOf, rwAccount, rwAccountPage, type Row } from './railway.helpers';

const MUTATIONS = ['RailwayProjectCreate', 'RailwayServiceCreate', 'RailwayTemplateDeploy', 'RailwayServiceDomainCreate', 'RailwayServiceDelete'];
const SHOP = { project_id: 'prj-shop', environment_id: 'env-shop-prod' };
const IMAGE = { ...SHOP, name: 'mailer', source: 'image', image: 'nginx:1.27' };
const INVENTORY = ['RailwayTokenContext', 'RailwayProjects', 'RailwayProjectDetail', 'RailwayEnvironmentDetail'];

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
}

async function setup(token: string = FakeRailway.TOKEN): Promise<Setup> {
    const railway = FakeRailway.install();
    const workspace = await WorkspaceFactory.new().create();

    return { railway, workspace, owner: await ownerOf(workspace), integration: await rwAccount(workspace, token) };
}

const accountUrl = (s: Setup): string => s.workspace.url('/integrations/' + s.integration.id);

const servicePage = (s: Setup, service: ExternalService): string => s.workspace.url('/external-services/' + service.id);

const make = (s: Setup, body: Row): Promise<TestResponse> => actingAs(s.owner).from(accountUrl(s)).post(accountUrl(s) + '/railway/services', body);

const addDomain = (s: Setup, service: ExternalService): Promise<TestResponse> => actingAs(s.owner).from(servicePage(s, service)).post(servicePage(s, service) + '/railway/domain');

const remove = (s: Setup, service: ExternalService, body: Row): Promise<TestResponse> => actingAs(s.owner).from(servicePage(s, service)).delete(servicePage(s, service) + '/railway', body);

/** A service imported the usual way. */
const imported = async (s: Setup, serviceId: string, environmentId = 'env-shop-prod'): Promise<ExternalService> =>
    (await RailwayImport.make().import(s.integration, s.workspace, [{ environmentId, serviceId }], s.owner))[0];

const named = (name: string): Promise<ExternalService> => ExternalService.query().where('name', name).sole();

const mutations = (railway: FakeRailway) => railway.calls.filter((call) => MUTATIONS.includes(call.operation)).map((call) => [call.operation, call.variables]);

test('the account page offers where a service can go, from the inventory it read, to people who can change things', async () => {
    const s = await setup();

    expect((await rwAccountPage(s.workspace, s.integration)).create).toEqual({
        workspaces: [{ id: 'ws-acme', name: 'Acme' }],
        projects: [
            { id: 'prj-blog', name: 'Blog', workspaceId: 'ws-acme', environments: [{ id: 'env-blog-prod', name: 'production' }] },
            { id: 'prj-shop', name: 'shop', workspaceId: 'ws-acme', environments: [{ id: 'env-shop-prod', name: 'production' }, { id: 'env-shop-pr', name: 'shop-pr-12' }] },
        ],
        templates: [{ code: 'postgres', name: 'PostgreSQL' }, { code: 'redis', name: 'Redis' }, { code: 'mysql', name: 'MySQL' }, { code: 'mongo', name: 'MongoDB' }],
    });
    expect(s.railway.operations().every((operation) => INVENTORY.includes(operation))).toBe(true);

    const viewer = await UserFactory.new().create();
    await s.workspace.members().attach(viewer, { role: 'viewer' });
    actingAs(viewer);
    expect(await new RailwayProvider().accountPage(s.integration)).toMatchObject({ canImport: false, create: null });
});

describe('making a service', () => {
    test('from an image in a project the token sees: made, imported at once and pending while Railway deploys it', async () => {
        const s = await setup();

        (await make(s, { ...IMAGE, image: 'ghcr.io/acme/mailer:1.2' }))
            .assertSessionHasNoErrors()
            .assertRedirect(accountUrl(s))
            .assertInertiaFlash('toast.message', 'Made mailer at Railway and imported it. Railway is deploying it now.');

        expect(mutations(s.railway)).toEqual([['RailwayServiceCreate', { input: { projectId: 'prj-shop', environmentId: 'env-shop-prod', name: 'mailer', source: { image: 'ghcr.io/acme/mailer:1.2' } } }]]);
        expect((await named('mailer')).toArray()).toMatchObject({ workspace_id: s.workspace.id, kind: 'app', provider: 'Railway', integration_id: s.integration.id, resource: 'env-shop-prod:svc-new-1', created_by: s.owner.id });
        expect((await named('mailer')).url).toBe('https://railway.com/project/prj-shop/service/svc-new-1?environmentId=env-shop-prod');
        const row = await RailwayService.query().where('service_id', 'svc-new-1').sole();
        expect(row.toArray()).toMatchObject({ project_name: 'shop', environment_name: 'production', service_name: 'mailer' });
        expect(row.details).toMatchObject({ status: 'pending', source: { image: 'ghcr.io/acme/mailer:1.2', repo: null }, deployment: { status: 'QUEUED' } });

        const activity = await Activity.query().where('action', 'integration.railway_create').sole();
        expect(activity.meta).toEqual({ provider: 'Railway', account: 'Acme', project: 'shop', environment: 'production', source: 'image', from: 'ghcr.io/acme/mailer:1.2' });
        expect(await ActivityLine.sentence(activity)).toBe(s.owner.name + ' made mailer at Railway (Acme)');
        expect(ActivityLine.describe(activity, true)).toMatchObject({ detail: 'ghcr.io/acme/mailer:1.2', tone: 'good' });
        expect(ActivityGroups.of('integration.railway_create')).toBe('workspace');

        // Imported from its project read again, not the whole account.
        expect(s.railway.operations().slice(s.railway.operations().indexOf('RailwayServiceCreate') + 1)).toEqual(['RailwayProjectDetail']);
        Queue.assertPushed(RefreshRailwayService, (job: RefreshRailwayService) => job.rowId === row.id && job.delaySeconds !== null);
        expect((await rwAccountPage(s.workspace, s.integration)).imported).toHaveProperty(['env-shop-prod:svc-new-1']);
    });

    test('a service made a moment ago without a deployment yet still shows pending', async () => {
        const s = await setup();
        // Railway hasn't queued the deploy by the time it's read.
        const original = s.railway.deploy.bind(s.railway);
        s.railway.deploy = (serviceId, environmentId, status, overrides) => (status === 'QUEUED' ? '' : original(serviceId, environmentId, status, overrides));

        (await make(s, IMAGE)).assertSessionHasNoErrors();

        expect((await RailwayService.query().sole()).details).toMatchObject({ status: 'pending', deployment: null });
    });

    test('in a new project, made first in the token’s only workspace, in its first environment; a branch goes along when given', async () => {
        const s = await setup();

        (await make(s, { new_project: 'Mail', name: 'mailer', source: 'repo', repo: 'acme/mailer', branch: '' })).assertSessionHasNoErrors();
        (await make(s, { ...SHOP, name: 'worker 2', source: 'repo', repo: 'acme/shop', branch: 'release/2.0' })).assertSessionHasNoErrors();

        expect(mutations(s.railway)).toEqual([
            ['RailwayProjectCreate', { input: { name: 'Mail', workspaceId: 'ws-acme' } }],
            ['RailwayServiceCreate', { input: { projectId: 'prj-new-1', environmentId: 'env-new-1', name: 'mailer', source: { repo: 'acme/mailer' } } }],
            ['RailwayServiceCreate', { input: { projectId: 'prj-shop', environmentId: 'env-shop-prod', name: 'worker 2', source: { repo: 'acme/shop' }, branch: 'release/2.0' } }],
        ]);
        expect((await RailwayService.query().where('service_name', 'mailer').sole()).toArray()).toMatchObject({ project_id: 'prj-new-1', project_name: 'Mail', environment_id: 'env-new-1', environment_name: 'production' });
        const meta = { provider: 'Railway', account: 'Acme', project: 'Mail', environment: 'production', source: 'repo', from: 'acme/mailer', new_project: true };
        expect((await Activity.query().where('action', 'integration.railway_create').orderBy('id').firstOrFail()).meta).toEqual(meta);
    });

    test('with several workspaces, a new project needs one of them', async () => {
        const s = await setup(FakeRailway.ACCOUNT_TOKEN);
        const body = { new_project: 'Mail', name: 'mailer', source: 'image', image: 'nginx:1.27' };

        (await make(s, body)).assertSessionHasErrors({ workspace_id: 'Pick the Railway workspace to make the project in.' });
        (await make(s, { ...body, workspace_id: 'ws-nope' })).assertSessionHasErrors({ workspace_id: 'Pick the Railway workspace to make the project in.' });
        expect(mutations(s.railway)).toEqual([]);

        (await make(s, { ...body, workspace_id: 'ws-side' })).assertSessionHasNoErrors();
        expect(mutations(s.railway)[0]).toEqual(['RailwayProjectCreate', { input: { name: 'Mail', workspaceId: 'ws-side' } }]);
    });

    test('a repository Railway’s GitHub app can’t see is refused in Railway’s words, nothing is imported, and a project made first is said to be there', async () => {
        const s = await setup();
        const said = 'Failed to fetch GitHub repo owner/missing. Make sure the Railway GitHub app is installed and has access to it';
        const hidden = { errors: [{ message: said }], data: null };
        s.railway.failNext('RailwayServiceCreate', 200, hidden).failNext('RailwayServiceCreate', 200, hidden);
        s.railway.failNext('RailwayServiceCreate', 200, { errors: [{ message: 'Repository not found' }], data: null });

        (await make(s, { ...SHOP, name: 'bot', source: 'repo', repo: 'owner/missing' })).assertSessionHasErrors({ railway: `Railway said: ${said}.` });
        (await make(s, { new_project: 'Bots', name: 'bot', source: 'repo', repo: 'owner/missing' })).assertSessionHasErrors({
            railway: `Railway said: ${said}. ServerOS made the project Bots at Railway first, and it’s still there.`,
        });
        // Railway's "not found" for a repository gets words about the GitHub app.
        (await make(s, { ...SHOP, name: 'bot', source: 'repo', repo: 'acme/private' })).assertSessionHasErrors({
            railway: 'Railway can’t see acme/private. Check the name, and that Railway’s GitHub app has access to it.',
        });

        expect(mutations(s.railway).map(([operation]) => operation)).toEqual(['RailwayServiceCreate', 'RailwayProjectCreate', 'RailwayServiceCreate', 'RailwayServiceCreate']);
        expect(await ExternalService.query().count()).toBe(0);
        expect(await Activity.query().where('action', 'integration.railway_create').count()).toBe(0);
        Queue.assertNotPushed(RefreshRailwayService);
    });

    const WORDS = 'Use letters, numbers, spaces, dashes and underscores, like web or api-worker.';
    test.each<[string, Row, string, string | null]>([
        ['no name', { name: '' }, 'name', null],
        ['a name with a symbol', { name: 'web!' }, 'name', WORDS],
        ['a name starting with a dash', { name: ' -web' }, 'name', WORDS],
        ['a name too long', { name: 'w'.repeat(61) }, 'name', null],
        ['no image', { image: '' }, 'image', 'Type the image to run, like nginx:1.27.'],
        ['an image in capitals', { image: 'Nginx:latest' }, 'image', 'Use an image like nginx:1.27 or ghcr.io/owner/app:tag.'],
        ['an image with a space', { image: 'nginx latest' }, 'image', null],
        ['a repository without an owner', { source: 'repo', repo: 'acme' }, 'repo', 'Use the repository’s owner and name, like acme/shop.'],
        ['a repository URL', { source: 'repo', repo: 'https://github.com/acme/shop' }, 'repo', null],
        ['a branch with a space', { source: 'repo', repo: 'acme/shop', branch: 'my branch' }, 'branch', 'Use a branch name, like main.'],
        ['a template not offered', { source: 'template', template: 'sqlite' }, 'template', 'Pick a database from the list.'],
        ['no template', { source: 'template' }, 'template', 'Pick a database from the list.'],
        ['another source', { source: 'zip' }, 'source', null],
        ['no project', { project_id: null, environment_id: null }, 'project_id', 'Pick a project, or name a new one.'],
        ['no environment', { environment_id: null }, 'environment_id', 'Pick an environment.'],
        ['a new project with a symbol', { project_id: null, new_project: 'my project!' }, 'new_project', WORDS],
    ])('%s is turned away before Railway is asked', async (_, change, key, message) => {
        const s = await setup();

        (await make(s, { ...IMAGE, ...change })).assertSessionHasErrors(message === null ? key : { [key]: message });

        expect(s.railway.calls).toEqual([]);
    });

    test('where it goes is checked against what the token sees, and images of any registry are fine', async () => {
        const s = await setup();

        (await make(s, { ...IMAGE, environment_id: 'env-blog-prod' })).assertSessionHasErrors({ environment_id: 'Pick an environment of that project.' });
        (await make(s, { ...IMAGE, project_id: 'prj-blog', environment_id: 'env-blog-staging' })).assertSessionHasErrors({ environment_id: 'Pick an environment of that project.' });
        (await make(s, { ...IMAGE, project_id: 'prj-lab', environment_id: 'env-lab-prod' })).assertSessionHasErrors({ project_id: 'Railway doesn’t list that project for this token. Refresh and pick again.' });
        expect(mutations(s.railway)).toEqual([]);
        expect(await Activity.query().where('action', 'integration.railway_create').count()).toBe(0);

        for (const image of ['redis', 'ghcr.io/owner/app:tag', 'registry.example.com:5000/team/app_2:v1.2-rc.1', 'nginx@sha256:' + 'a'.repeat(64)]) {
            (await make(s, { ...IMAGE, name: 'ok ' + image.length, image })).assertSessionHasNoErrors();
        }
    });
});

describe('making a database', () => {
    test('it’s deployed from Railway’s template and imported once its service shows up', async () => {
        const s = await setup();

        (await make(s, { ...SHOP, name: 'db', source: 'template', template: 'postgres' }))
            .assertSessionHasNoErrors()
            .assertInertiaFlash('toast.message', 'Railway is making db. It’s imported into Services when it shows up, in a minute or so.');

        expect(s.railway.calls.find((call) => call.operation === 'RailwayTemplate')?.variables).toEqual({ code: 'postgres' });
        const [[operation, variables]] = mutations(s.railway);
        expect([operation, variables.input]).toMatchObject(['RailwayTemplateDeploy', { templateId: 'tpl-postgres', projectId: 'prj-shop', environmentId: 'env-shop-prod' }]);
        // The template's one service is named as asked, the rest of its config as Railway sent it.
        expect(variables.input.serializedConfig.services['tpl-postgres-service']).toEqual({ name: 'db', source: { image: 'postgres:latest' }, variables: {}, volumeMounts: { 'tpl-postgres-volume': { mountPath: '/data' } } });
        expect(await ExternalService.query().count()).toBe(0);
        expect((await Activity.query().where('action', 'integration.railway_create').sole()).meta).toMatchObject({ source: 'template', from: 'PostgreSQL' });

        const [first] = Queue.pushed(ImportRailwayTemplate) as ImportRailwayTemplate[];
        expect([...first.before].sort()).toEqual(['svc-api', 'svc-cron', 'svc-db', 'svc-web']);
        expect([first.integrationId, first.userId, first.projectId, first.environmentId, first.expected, first.names, first.attempt]).toEqual([s.integration.id, s.owner.id, 'prj-shop', 'env-shop-prod', 1, ['db'], 1]);
        expect(first.delaySeconds).not.toBeNull();

        // A minute later Railway's workflow hasn't made it yet: it looks again.
        await first.handle();
        expect(await ExternalService.query().count()).toBe(0);
        const second = Queue.pushed(ImportRailwayTemplate)[1] as ImportRailwayTemplate;
        expect(second.attempt).toBe(2);

        expect(s.railway.finishTemplates()).toEqual(['svc-new-1']);
        // A teammate made a service there meanwhile: it isn't the template's, so it stays out.
        s.railway.service('svc-mate', 'prj-shop', 'mate', 'env-shop-prod');
        await second.handle();

        expect((await ExternalService.query().sole()).toArray()).toMatchObject({ name: 'db', kind: 'database', resource: 'env-shop-prod:svc-new-1', created_by: s.owner.id });
        expect((await RailwayService.query().sole()).details).toMatchObject({ status: 'pending', source: { image: 'postgres:latest', repo: null } });
        expect((await Activity.query().where('action', 'integration.railway_import').sole()).toArray()).toMatchObject({ meta: { provider: 'Railway', count: 1, names: 'db' }, user_id: s.owner.id });
        // All the template makes is there: no more looking.
        Queue.assertPushed(ImportRailwayTemplate, 2);
    });

    test('in a new project nothing is read before, and the service is imported from there', async () => {
        const s = await setup();

        (await make(s, { new_project: 'Data', name: 'cache', source: 'template', template: 'redis' })).assertSessionHasNoErrors();

        expect(s.railway.operations().filter((operation) => !INVENTORY.includes(operation))).toEqual(['RailwayTemplate', 'RailwayProjectCreate', 'RailwayTemplateDeploy']);
        const job = Queue.pushed(ImportRailwayTemplate)[0] as ImportRailwayTemplate;
        expect([job.projectId, job.environmentId, job.before]).toEqual(['prj-new-1', 'env-new-1', []]);

        s.railway.finishTemplates();
        await job.handle();
        expect((await RailwayService.query().sole()).project_name).toBe('Data');
        expect((await named('cache')).kind).toBe('cache');
    });

    test('a template’s services that never show up are looked for five times, and a failing account stops it', async () => {
        const s = await setup();
        const all = ['svc-web', 'svc-api', 'svc-db', 'svc-cron'];

        await new ImportRailwayTemplate(s.integration.id, s.owner.id, 'prj-shop', 'env-shop-prod', all, 1, ['db'], 4).handle();
        await (Queue.pushed(ImportRailwayTemplate)[0] as ImportRailwayTemplate).handle();
        Queue.assertPushed(ImportRailwayTemplate, 1);

        await s.integration.forceFill({ status: Integration.FAILING }).save();
        const calls = s.railway.calls.length;
        await new ImportRailwayTemplate(s.integration.id, s.owner.id, 'prj-shop', 'env-shop-prod', all, 1, ['db'], 1).handle();
        expect(s.railway.calls).toHaveLength(calls);
        Queue.assertPushed(ImportRailwayTemplate, 1);
        expect(await ExternalService.query().count()).toBe(0);
    });
});

test('a Railway domain is added, kept in the details, and becomes the address only when that was Railway’s dashboard', async () => {
    const s = await setup();
    const api = await imported(s, 'svc-api');
    const ghost = await imported(s, 'svc-ghost', 'env-blog-prod');

    (await addDomain(s, api)).assertSessionHasNoErrors().assertRedirect(servicePage(s, api)).assertInertiaFlash('toast.message', 'Added api-production.up.railway.app to API.');
    (await addDomain(s, ghost)).assertSessionHasNoErrors();

    expect(mutations(s.railway)[0]).toEqual(['RailwayServiceDomainCreate', { input: { serviceId: 'svc-api', environmentId: 'env-shop-prod' } }]);
    expect((await RailwayService.query().where('service_id', 'svc-api').sole()).details?.domains).toEqual(['api-production.up.railway.app']);
    expect((await named('API')).url).toBe('https://api-production.up.railway.app');
    expect((await RailwayService.query().where('service_id', 'svc-ghost').sole()).details?.domains).toEqual(['blog.example.com', 'ghost-production.up.railway.app']);
    expect((await named('ghost')).url).toBe('https://blog.example.com');

    const activity = await Activity.query().where('action', 'external_service.railway_domain').orderBy('id').firstOrFail();
    expect(activity.meta).toEqual({ domain: 'api-production.up.railway.app' });
    expect(await ActivityLine.sentence(activity)).toBe(s.owner.name + ' added a Railway domain to API (api-production.up.railway.app)');
    expect(ActivityGroups.of('external_service.railway_domain')).toBe('services');

    (await addDomain(s, api)).assertSessionHasErrors({ railway: 'API has a Railway domain already: api-production.up.railway.app.' });
    expect(mutations(s.railway)).toHaveLength(2);
});

describe('deleting at Railway', () => {
    test('needs the name typed, reads its project first, deletes it, removes it from Services and is recorded', async () => {
        const s = await setup();
        const api = await imported(s, 'svc-api');

        (await remove(s, api, { confirm: 'nope' })).assertSessionHasErrors({ confirm: 'Type API to delete it.' });
        (await remove(s, api, {})).assertSessionHasErrors({ confirm: 'Type API to delete it.' });
        expect(mutations(s.railway)).toEqual([]);

        (await remove(s, api, { confirm: ' API ' })).assertSessionHasNoErrors().assertRedirect(s.workspace.url('/services')).assertInertiaFlash('toast.message', 'Deleted API at Railway.');

        expect(s.railway.operations().slice(-2)).toEqual(['RailwayProjectDetail', 'RailwayServiceDelete']);
        expect(mutations(s.railway)).toEqual([['RailwayServiceDelete', { id: 'svc-api', environmentId: 'env-shop-prod' }]]);
        expect(await ExternalService.query().count()).toBe(0);
        expect(await RailwayService.query().count()).toBe(0);
        const activity = await Activity.query().where('action', 'external_service.railway_delete').sole();
        expect(activity.meta).toEqual({ project: 'shop', environment: 'production' });
        expect(await ActivityLine.sentence(activity)).toBe(s.owner.name + ' deleted API from production at Railway');
        expect(ActivityLine.describe(activity, false).tone).toBe('warn');
    });

    test.each<[string, string, string, string]>([
        ['svc-web', 'env-shop-prod', 'web', 'web also runs in shop-pr-12.'],
        ['svc-ghost', 'env-blog-prod', 'ghost', 'This token can’t see every environment of Blog, so ghost may run in one it can’t see.'],
    ])('%s is refused when it may run in another environment, and nothing changes', async (serviceId, environmentId, name, why) => {
        const s = await setup();
        const service = await imported(s, serviceId, environmentId);

        (await remove(s, service, { confirm: name })).assertSessionHasErrors({ railway: why + ' Delete it in Railway, where you pick the environment.' });

        expect(mutations(s.railway)).toEqual([]);
        expect(await ExternalService.query().count()).toBe(1);
    });

    test('a token that’s only a member of the Railway workspace is told it can’t, and nothing is removed', async () => {
        const s = await setup();
        const api = await imported(s, 'svc-api');
        s.railway.failNext('RailwayServiceDelete', 200, NOT_AUTHORIZED);

        (await remove(s, api, { confirm: 'API' })).assertSessionHasErrors({ railway: 'Railway didn’t let this token delete API. Only admins of the Railway workspace can delete services; members can’t.' });

        expect(await ExternalService.query().count()).toBe(1);
        expect(await Activity.query().where('action', 'external_service.railway_delete').count()).toBe(0);
    });

    test('a service Railway deleted already, answered "Not Authorized", goes from Services too', async () => {
        const s = await setup();
        const api = await imported(s, 'svc-api');
        s.railway.failNext('RailwayServiceDelete', 200, NOT_AUTHORIZED);
        const answer = s.railway.handle.bind(s.railway);
        s.railway.handle = async (request) => {
            if (String(request.data()?.query).includes('RailwayServiceDelete')) s.railway.instances.delete('env-shop-prod:svc-api');
            return answer(request);
        };

        (await remove(s, api, { confirm: 'API' })).assertSessionHasNoErrors();

        expect(await ExternalService.query().count()).toBe(0);
    });
});
