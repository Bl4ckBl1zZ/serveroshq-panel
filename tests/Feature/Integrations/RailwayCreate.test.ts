/** Using Railway like a cloud provider: making services from an account's page, adding a Railway domain, and deleting a service at Railway. */
import { beforeEach, describe, expect, test } from 'vitest';
import { ImportRailwayTemplate } from '@/server/jobs/ImportRailwayTemplate';
import { RefreshRailwayService } from '@/server/jobs/RefreshRailwayService';
import { app } from '@/server/laravel/container';
import { now } from '@/server/laravel/clock';
import { Activity } from '@/server/models/Activity';
import { ExternalService } from '@/server/models/ExternalService';
import { Integration } from '@/server/models/Integration';
import { RailwayService } from '@/server/models/RailwayService';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Queue } from '@/server/queue';
import { ActivityGroups } from '@/server/support/Activity/ActivityGroups';
import { ActivityLine } from '@/server/support/Activity/ActivityLine';
import { Capability } from '@/server/support/Integrations/Capability';
import { RailwayImport } from '@/server/support/Integrations/Railway/RailwayImport';
import { RailwayProvider } from '@/server/support/Integrations/Railway/RailwayProvider';
import { UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, travel, travelTo, type TestResponse } from '@tests/harness';
import { FakeRailway } from '@tests/Support/FakeRailway';
import { deferredOnly } from './devnet.helpers';

type Row = Record<string, unknown>;

const FAILING = 'Railway stopped taking this token. Connect it again first.';
const UNAVAILABLE = 'Railway isn’t answering properly right now. Try again in a few minutes.';
const MUTATIONS = ['RailwayProjectCreate', 'RailwayServiceCreate', 'RailwayTemplateDeploy', 'RailwayServiceDomainCreate', 'RailwayServiceDelete'];
const SHOP = { project_id: 'prj-shop', environment_id: 'env-shop-prod' };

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
    const integration = await workspace.integrations().create({
        provider: 'railway',
        label: 'Acme',
        credentials: { token },
        fingerprint: Integration.fingerprintOf('railway', { token }),
        meta: { workspaces: 1, workspace: 'Acme', names: 'Acme' },
        status: Integration.CONNECTED,
        last_checked_at: now(),
    });

    return { railway, workspace, owner: (await workspace.related<User>('owner'))!, integration };
}

const accountUrl = (s: Setup): string => s.workspace.url('/integrations/' + s.integration.id);

const servicePage = (s: Setup, service: ExternalService): string => s.workspace.url('/external-services/' + service.id);

async function make(s: Setup, body: Row, as: User | null = null): Promise<TestResponse> {
    return actingAs(as ?? s.owner)
        .from(accountUrl(s))
        .post(accountUrl(s) + '/railway/services', body);
}

async function addDomain(s: Setup, service: ExternalService, as: User | null = null): Promise<TestResponse> {
    return actingAs(as ?? s.owner)
        .from(servicePage(s, service))
        .post(servicePage(s, service) + '/railway/domain');
}

async function remove(s: Setup, service: ExternalService, body: Row, as: User | null = null): Promise<TestResponse> {
    return actingAs(as ?? s.owner)
        .from(servicePage(s, service))
        .delete(servicePage(s, service) + '/railway', body);
}

async function account(s: Setup): Promise<Row> {
    const show = (await actingAs(s.owner).get(accountUrl(s))).assertOk();

    return (await deferredOnly(s.owner, accountUrl(s), show)).account as Row;
}

/** A service imported the usual way. */
async function imported(s: Setup, serviceId: string, environmentId = 'env-shop-prod'): Promise<ExternalService> {
    return (await RailwayImport.make().import(s.integration, s.workspace, [{ environmentId, serviceId }], s.owner))[0];
}

const named = (name: string): Promise<ExternalService> => ExternalService.query().where('name', name).sole();

const mutations = (railway: FakeRailway) => railway.calls.filter((call) => MUTATIONS.includes(call.operation));

const sentence = async (action: string): Promise<string> => ActivityLine.sentence(await Activity.query().where('action', action).orderBy('id', 'desc').firstOrFail());

describe('options', () => {
    test('the account page offers where a service can go, from the inventory it read, to people who can change things', async () => {
        const s = await setup();

        const create = (await account(s)).create as Row;
        expect(create).toEqual({
            workspaces: [{ id: 'ws-acme', name: 'Acme' }],
            projects: [
                { id: 'prj-blog', name: 'Blog', workspaceId: 'ws-acme', environments: [{ id: 'env-blog-prod', name: 'production' }] },
                {
                    id: 'prj-shop',
                    name: 'shop',
                    workspaceId: 'ws-acme',
                    environments: [
                        { id: 'env-shop-prod', name: 'production' },
                        { id: 'env-shop-pr', name: 'shop-pr-12' },
                    ],
                },
            ],
            templates: [
                { code: 'postgres', name: 'PostgreSQL' },
                { code: 'redis', name: 'Redis' },
                { code: 'mysql', name: 'MySQL' },
                { code: 'mongo', name: 'MongoDB' },
            ],
        });
        // Nothing past the inventory was asked for.
        expect(s.railway.operations().every((operation) => ['RailwayTokenContext', 'RailwayProjects', 'RailwayProjectDetail', 'RailwayEnvironmentDetail'].includes(operation))).toBe(true);

        const viewer = await UserFactory.new().create();
        await s.workspace.members().attach(viewer, { role: 'viewer' });
        actingAs(viewer);
        expect((await new RailwayProvider().accountPage(s.integration)).create).toBeNull();
    });

    test('the account says it can make and delete services', () => {
        expect(Capability.CreateServices.toArray()).toEqual({
            key: 'create_services',
            label: 'Make and delete services',
            description: 'Makes a service from an image, a GitHub repository or a database template in a project you pick, imports it, and deletes services at Railway.',
        });
        expect(new RailwayProvider().capabilities().at(-1)).toBe(Capability.CreateServices);
    });
});

describe('making a service', () => {
    test('from an image in a project the token sees: made, imported at once and pending while Railway deploys it', async () => {
        const s = await setup();

        (await make(s, { ...SHOP, name: 'mailer', source: 'image', image: 'ghcr.io/acme/mailer:1.2' }))
            .assertSessionHasNoErrors()
            .assertRedirect(accountUrl(s))
            .assertInertiaFlash('toast.message', 'Made mailer at Railway and imported it. Railway is deploying it now.');

        expect(mutations(s.railway).map((call) => [call.operation, call.variables])).toEqual([
            ['RailwayServiceCreate', { input: { projectId: 'prj-shop', environmentId: 'env-shop-prod', name: 'mailer', source: { image: 'ghcr.io/acme/mailer:1.2' } } }],
        ]);
        expect((await named('mailer')).toArray()).toMatchObject({
            workspace_id: s.workspace.id,
            kind: 'app',
            provider: 'Railway',
            logo: 'railway',
            url: 'https://railway.com/project/prj-shop/service/svc-new-1?environmentId=env-shop-prod',
            integration_id: s.integration.id,
            resource: 'env-shop-prod:svc-new-1',
            created_by: s.owner.id,
        });
        const row = await RailwayService.query().where('service_id', 'svc-new-1').sole();
        expect(row.toArray()).toMatchObject({ project_id: 'prj-shop', project_name: 'shop', environment_id: 'env-shop-prod', environment_name: 'production', service_name: 'mailer' });
        expect(row.details).toMatchObject({ status: 'pending', source: { image: 'ghcr.io/acme/mailer:1.2', repo: null }, deployment: { status: 'QUEUED' } });

        const activity = await Activity.query().where('action', 'integration.railway_create').sole();
        expect(activity.meta).toEqual({ provider: 'Railway', account: 'Acme', project: 'shop', environment: 'production', source: 'image', from: 'ghcr.io/acme/mailer:1.2' });
        expect(await ActivityLine.sentence(activity)).toBe(s.owner.name + ' made mailer at Railway (Acme)');
        expect(ActivityLine.describe(activity, true)).toMatchObject({ detail: 'ghcr.io/acme/mailer:1.2', tone: 'good' });
        expect(ActivityGroups.of('integration.railway_create')).toBe('workspace');

        // Imported from its project read again, not the whole account.
        expect(s.railway.operations().slice(s.railway.operations().indexOf('RailwayServiceCreate') + 1)).toEqual(['RailwayProjectDetail']);
        Queue.assertPushed(RefreshRailwayService, (job: RefreshRailwayService) => job.rowId === row.id && job.delaySeconds !== null);
        expect((await account(s)).imported).toHaveProperty(['env-shop-prod:svc-new-1']);
    });

    test('a service made a moment ago without a deployment yet still shows pending', async () => {
        const s = await setup();
        // Railway hasn't queued the deploy by the time it's read.
        const original = s.railway.deploy.bind(s.railway);
        s.railway.deploy = (serviceId, environmentId, status, overrides) => (status === 'QUEUED' ? '' : original(serviceId, environmentId, status, overrides));

        (await make(s, { ...SHOP, name: 'mailer', source: 'image', image: 'nginx:1.27' })).assertSessionHasNoErrors();

        expect((await RailwayService.query().sole()).details).toMatchObject({ status: 'pending', deployment: null });
    });

    test('in a new project, made first in the token’s only workspace, in its first environment; a branch goes along when given', async () => {
        const s = await setup();

        (await make(s, { new_project: 'Mail', name: 'mailer', source: 'repo', repo: 'acme/mailer', branch: '' })).assertSessionHasNoErrors();

        expect(mutations(s.railway).map((call) => [call.operation, call.variables])).toEqual([
            ['RailwayProjectCreate', { input: { name: 'Mail', workspaceId: 'ws-acme' } }],
            ['RailwayServiceCreate', { input: { projectId: 'prj-new-1', environmentId: 'env-new-1', name: 'mailer', source: { repo: 'acme/mailer' } } }],
        ]);
        expect((await RailwayService.query().sole()).toArray()).toMatchObject({ project_id: 'prj-new-1', project_name: 'Mail', environment_id: 'env-new-1', environment_name: 'production' });
        expect((await Activity.query().where('action', 'integration.railway_create').sole()).meta).toEqual({
            provider: 'Railway',
            account: 'Acme',
            project: 'Mail',
            environment: 'production',
            source: 'repo',
            from: 'acme/mailer',
            new_project: true,
        });

        (await make(s, { ...SHOP, name: 'worker 2', source: 'repo', repo: 'acme/shop', branch: 'release/2.0' })).assertSessionHasNoErrors();
        expect(mutations(s.railway).at(-1)?.variables).toEqual({
            input: { projectId: 'prj-shop', environmentId: 'env-shop-prod', name: 'worker 2', source: { repo: 'acme/shop' }, branch: 'release/2.0' },
        });
    });

    test('with several workspaces, a new project needs one of them', async () => {
        const s = await setup(FakeRailway.ACCOUNT_TOKEN);
        const body = { new_project: 'Mail', name: 'mailer', source: 'image', image: 'nginx:1.27' };

        (await make(s, body)).assertSessionHasErrors({ workspace_id: 'Pick the Railway workspace to make the project in.' });
        (await make(s, { ...body, workspace_id: 'ws-nope' })).assertSessionHasErrors({ workspace_id: 'Pick the Railway workspace to make the project in.' });
        expect(mutations(s.railway)).toEqual([]);

        (await make(s, { ...body, workspace_id: 'ws-side' })).assertSessionHasNoErrors();
        expect(mutations(s.railway)[0].variables).toEqual({ input: { name: 'Mail', workspaceId: 'ws-side' } });
        expect(s.railway.projects.get('prj-new-1')).toMatchObject({ name: 'Mail', workspaceId: 'ws-side' });
    });

    test('a repository Railway’s GitHub app can’t see is refused in Railway’s words, nothing is imported, and a project made first is said to be there', async () => {
        const s = await setup();
        const refused = 'Railway said: Failed to fetch GitHub repo owner/missing. Make sure the Railway GitHub app is installed and has access to it.';

        (await make(s, { ...SHOP, name: 'bot', source: 'repo', repo: 'owner/missing' })).assertSessionHasErrors({ railway: refused });

        (await make(s, { new_project: 'Bots', name: 'bot', source: 'repo', repo: 'owner/missing' })).assertSessionHasErrors({
            railway: refused + ' ServerOS made the project Bots at Railway first, and it’s still there.',
        });
        expect(s.railway.projects.get('prj-new-1')?.name).toBe('Bots');
        expect(mutations(s.railway).map((call) => call.operation)).toEqual(['RailwayServiceCreate', 'RailwayProjectCreate', 'RailwayServiceCreate']);

        // Railway's "not found" for a repository gets words about the GitHub app.
        s.railway.failNext('RailwayServiceCreate', 200, { errors: [{ message: 'Repository not found' }], data: null });
        (await make(s, { ...SHOP, name: 'bot', source: 'repo', repo: 'acme/private' })).assertSessionHasErrors({
            railway: 'Railway can’t see acme/private. Check the name, and that Railway’s GitHub app has access to it.',
        });

        expect(await ExternalService.query().count()).toBe(0);
        expect(await RailwayService.query().count()).toBe(0);
        expect(await Activity.query().where('action', 'integration.railway_create').count()).toBe(0);
        Queue.assertNotPushed(RefreshRailwayService);
    });

    test('a mutation that failed with a server error is never sent again, and nothing is imported', async () => {
        const s = await setup();
        s.railway.failNext('RailwayServiceCreate', 500);

        (await make(s, { ...SHOP, name: 'mailer', source: 'image', image: 'nginx:1.27' })).assertSessionHasErrors({ railway: UNAVAILABLE });

        expect(mutations(s.railway)).toHaveLength(1);
        expect(s.railway.services.has('svc-new-1')).toBe(false);
        expect(await ExternalService.query().count()).toBe(0);
    });

    test('the request is checked before Railway is asked, then where it goes against what the token sees', async () => {
        const s = await setup();
        const image = { ...SHOP, name: 'web 2', source: 'image', image: 'nginx:1.27' };
        const nameWords = 'Use letters, numbers, spaces, dashes and underscores, like web or api-worker.';
        // Spaced out, to stay under the route's ten requests a minute.
        const check = async (body: Row): Promise<TestResponse> => {
            travel(7).seconds();

            return make(s, body);
        };

        (await check({ ...image, name: '' })).assertSessionHasErrors('name');
        (await check({ ...image, name: 'web!' })).assertSessionHasErrors({ name: nameWords });
        (await check({ ...image, name: ' -web' })).assertSessionHasErrors({ name: nameWords });
        (await check({ ...image, name: 'w'.repeat(61) })).assertSessionHasErrors('name');
        (await check({ ...image, image: '' })).assertSessionHasErrors({ image: 'Type the image to run, like nginx:1.27.' });
        (await check({ ...image, image: 'Nginx:latest' })).assertSessionHasErrors({ image: 'Use an image like nginx:1.27 or ghcr.io/owner/app:tag.' });
        (await check({ ...image, image: 'nginx latest' })).assertSessionHasErrors('image');
        (await check({ ...image, source: 'repo', repo: 'acme' })).assertSessionHasErrors({ repo: 'Use the repository’s owner and name, like acme/shop.' });
        (await check({ ...image, source: 'repo', repo: 'https://github.com/acme/shop' })).assertSessionHasErrors('repo');
        (await check({ ...image, source: 'repo', repo: 'acme/shop', branch: 'my branch' })).assertSessionHasErrors({ branch: 'Use a branch name, like main.' });
        (await check({ ...image, source: 'template', template: 'sqlite' })).assertSessionHasErrors({ template: 'Pick a database from the list.' });
        (await check({ ...image, source: 'template' })).assertSessionHasErrors({ template: 'Pick a database from the list.' });
        (await check({ ...image, source: 'zip' })).assertSessionHasErrors('source');
        (await check({ name: 'web 2', source: 'image', image: 'nginx:1.27' })).assertSessionHasErrors({ project_id: 'Pick a project, or name a new one.' });
        (await check({ project_id: 'prj-shop', name: 'web 2', source: 'image', image: 'nginx:1.27' })).assertSessionHasErrors({ environment_id: 'Pick an environment.' });
        (await check({ ...image, project_id: null, new_project: 'my project!' })).assertSessionHasErrors({ new_project: nameWords });
        expect(s.railway.calls).toEqual([]);

        (await check({ ...image, environment_id: 'env-blog-prod' })).assertSessionHasErrors({ environment_id: 'Pick an environment of that project.' });
        (await check({ ...image, project_id: 'prj-blog', environment_id: 'env-blog-staging' })).assertSessionHasErrors({ environment_id: 'Pick an environment of that project.' });
        (await check({ ...image, project_id: 'prj-lab', environment_id: 'env-lab-prod' })).assertSessionHasErrors({
            project_id: 'Railway doesn’t list that project for this token. Refresh and pick again.',
        });
        expect(mutations(s.railway)).toEqual([]);
        expect(await Activity.query().where('action', 'integration.railway_create').count()).toBe(0);

        // These are fine.
        for (const ok of ['redis', 'ghcr.io/owner/app:tag', 'registry.example.com:5000/team/app_2:v1.2-rc.1', 'nginx@sha256:' + 'a'.repeat(64)]) {
            (await check({ ...image, name: 'ok ' + ok.length, image: ok })).assertSessionHasNoErrors();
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
        const deploy = mutations(s.railway);
        expect(deploy.map((call) => call.operation)).toEqual(['RailwayTemplateDeploy']);
        expect(deploy[0].variables.input).toMatchObject({ templateId: 'tpl-postgres', projectId: 'prj-shop', environmentId: 'env-shop-prod' });
        // The template's one service is named as asked, the rest of its config as Railway sent it.
        expect(deploy[0].variables.input.serializedConfig.services['tpl-postgres-service']).toEqual({
            ...s.railway.templates.get('postgres')!.serializedConfig.services['tpl-postgres-service'],
            name: 'db',
        });
        expect(await ExternalService.query().count()).toBe(0);
        expect((await Activity.query().where('action', 'integration.railway_create').sole()).meta).toMatchObject({ source: 'template', from: 'PostgreSQL' });
        expect(await sentence('integration.railway_create')).toBe(s.owner.name + ' made db at Railway (Acme)');

        Queue.assertPushed(ImportRailwayTemplate, 1);
        const first = Queue.pushed(ImportRailwayTemplate)[0] as ImportRailwayTemplate;
        expect([...first.before].sort()).toEqual(['svc-api', 'svc-cron', 'svc-db', 'svc-web', 'svc-worker']);
        expect([first.integrationId, first.userId, first.projectId, first.environmentId, first.expected, first.names, first.attempt]).toEqual([s.integration.id, s.owner.id, 'prj-shop', 'env-shop-prod', 1, ['db'], 1]);
        expect(first.delaySeconds).not.toBeNull();

        // A minute later Railway's workflow hasn't made it yet: it looks again.
        await first.handle();
        expect(await ExternalService.query().count()).toBe(0);
        Queue.assertPushed(ImportRailwayTemplate, 2);
        const second = Queue.pushed(ImportRailwayTemplate)[1] as ImportRailwayTemplate;
        expect(second.attempt).toBe(2);

        expect(s.railway.finishTemplates()).toEqual(['svc-new-1']);
        // A teammate made a service there meanwhile: it isn't the template's, so it stays out.
        s.railway.service('svc-mate', 'prj-shop', 'mailer').instance('svc-mate', 'env-shop-prod');
        await second.handle();

        const db = await named('db');
        expect(db.toArray()).toMatchObject({ kind: 'database', integration_id: s.integration.id, resource: 'env-shop-prod:svc-new-1', created_by: s.owner.id });
        expect((await RailwayService.query().sole()).details).toMatchObject({ status: 'pending', source: { image: 'ghcr.io/railwayapp-templates/postgres-ssl:18', repo: null } });
        expect(await ExternalService.query().count()).toBe(1);
        const activity = await Activity.query().where('action', 'integration.railway_import').sole();
        expect(activity.meta).toEqual({ provider: 'Railway', count: 1, names: 'db' });
        expect(activity.user_id).toBe(s.owner.id);
        // All the template makes is there: no more looking.
        Queue.assertPushed(ImportRailwayTemplate, 2);
    });

    test('in a new project nothing is read before, and the service is imported from there', async () => {
        const s = await setup();

        (await make(s, { new_project: 'Data', name: 'cache', source: 'template', template: 'redis' })).assertSessionHasNoErrors();

        expect(s.railway.operations().filter((operation) => !['RailwayTokenContext', 'RailwayProjects', 'RailwayProjectDetail', 'RailwayEnvironmentDetail'].includes(operation))).toEqual([
            'RailwayTemplate',
            'RailwayProjectCreate',
            'RailwayTemplateDeploy',
        ]);
        const job = Queue.pushed(ImportRailwayTemplate)[0] as ImportRailwayTemplate;
        expect([job.projectId, job.environmentId, job.before]).toEqual(['prj-new-1', 'env-new-1', []]);

        s.railway.finishTemplates();
        await job.handle();
        expect((await named('cache')).kind).toBe('cache');
        expect((await RailwayService.query().sole()).project_name).toBe('Data');
    });

    test('a template’s services that never show up are looked for five times, and a failing account stops it', async () => {
        const s = await setup();
        const all = ['svc-web', 'svc-api', 'svc-worker', 'svc-db', 'svc-cron'];

        await new ImportRailwayTemplate(s.integration.id, s.owner.id, 'prj-shop', 'env-shop-prod', all, 1, ['db'], 4).handle();
        Queue.assertPushed(ImportRailwayTemplate, 1);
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

describe('a Railway domain', () => {
    test('is added, kept in the details, and becomes the address when that was Railway’s dashboard', async () => {
        const s = await setup();
        const api = await imported(s, 'svc-api');

        (await addDomain(s, api)).assertSessionHasNoErrors().assertRedirect(servicePage(s, api)).assertInertiaFlash('toast.message', 'Added api-production.up.railway.app to API.');

        expect(mutations(s.railway).map((call) => [call.operation, call.variables])).toEqual([['RailwayServiceDomainCreate', { input: { serviceId: 'svc-api', environmentId: 'env-shop-prod' } }]]);
        expect((await RailwayService.query().sole()).details?.domains).toEqual(['api-production.up.railway.app']);
        expect((await named('API')).url).toBe('https://api-production.up.railway.app');

        const activity = await Activity.query().where('action', 'external_service.railway_domain').sole();
        expect(activity.meta).toEqual({ domain: 'api-production.up.railway.app' });
        expect(await ActivityLine.sentence(activity)).toBe(s.owner.name + ' added a Railway domain to API (api-production.up.railway.app)');
        expect(ActivityGroups.of('external_service.railway_domain')).toBe('services');

        (await addDomain(s, api)).assertSessionHasErrors({ railway: 'API has a Railway domain already: api-production.up.railway.app.' });
        expect(mutations(s.railway)).toHaveLength(1);
    });

    test('a service with a domain of its own keeps its address', async () => {
        const s = await setup();
        const ghost = await imported(s, 'svc-ghost', 'env-blog-prod');

        (await addDomain(s, ghost)).assertSessionHasNoErrors();

        expect((await named('ghost')).url).toBe('https://blog.example.com');
        expect((await RailwayService.query().sole()).details?.domains).toEqual(['blog.example.com', 'ghost-production.up.railway.app']);
    });
});

describe('deleting at Railway', () => {
    test('needs the name typed, reads its project first, deletes it, removes it from Services and is recorded', async () => {
        const s = await setup();
        const api = await imported(s, 'svc-api');

        (await remove(s, api, { confirm: 'nope' })).assertSessionHasErrors({ confirm: 'Type API to delete it.' });
        (await remove(s, api, {})).assertSessionHasErrors({ confirm: 'Type API to delete it.' });
        expect(mutations(s.railway)).toEqual([]);

        (await remove(s, api, { confirm: ' API ' }))
            .assertSessionHasNoErrors()
            .assertRedirect(s.workspace.url('/services'))
            .assertInertiaFlash('toast.message', 'Deleted API at Railway.');

        expect(s.railway.operations().slice(-2)).toEqual(['RailwayProjectDetail', 'RailwayServiceDelete']);
        expect(mutations(s.railway).map((call) => [call.operation, call.variables])).toEqual([['RailwayServiceDelete', { id: 'svc-api', environmentId: 'env-shop-prod' }]]);
        expect(s.railway.instances.has('env-shop-prod:svc-api')).toBe(false);
        expect(await ExternalService.query().count()).toBe(0);
        expect(await RailwayService.query().count()).toBe(0);

        const activity = await Activity.query().where('action', 'external_service.railway_delete').sole();
        expect(activity.meta).toEqual({ project: 'shop', environment: 'production' });
        expect(await ActivityLine.sentence(activity)).toBe(s.owner.name + ' deleted API from production at Railway');
        expect(ActivityLine.describe(activity, false).tone).toBe('warn');
    });

    test('a service in another environment too, or in a project with one the token can’t see, is refused and nothing changes', async () => {
        const s = await setup();
        const pick = ' Delete it in Railway, where you pick the environment.';

        (await remove(s, await imported(s, 'svc-web'), { confirm: 'web' })).assertSessionHasErrors({ railway: 'web also runs in shop-pr-12.' + pick });
        (await remove(s, await imported(s, 'svc-ghost', 'env-blog-prod'), { confirm: 'ghost' })).assertSessionHasErrors({
            railway: 'This token can’t see every environment of Blog, so ghost may run in one it can’t see.' + pick,
        });

        expect(mutations(s.railway)).toEqual([]);
        expect(await ExternalService.query().count()).toBe(2);
    });

    test('a token that’s only a member of the Railway workspace is told it can’t, and nothing is removed', async () => {
        const s = await setup();
        const api = await imported(s, 'svc-api');
        s.railway.member(FakeRailway.TOKEN, ['ws-acme']);

        (await remove(s, api, { confirm: 'API' })).assertSessionHasErrors({
            railway: 'Railway didn’t let this token delete API. Only admins of the Railway workspace can delete services; members can’t.',
        });

        expect(s.railway.instances.has('env-shop-prod:svc-api')).toBe(true);
        expect(await ExternalService.query().count()).toBe(1);
        expect(await Activity.query().where('action', 'external_service.railway_delete').count()).toBe(0);
    });

    test('a service Railway deleted already, answered "Not Authorized", goes from Services too', async () => {
        const s = await setup();
        const api = await imported(s, 'svc-api');
        s.railway.failNext('RailwayServiceDelete', 200, { errors: [{ message: 'Not Authorized' }], data: null });
        const answer = s.railway.handle.bind(s.railway);
        s.railway.handle = async (request) => {
            if (String(request.data()?.query).includes('RailwayServiceDelete')) s.railway.instances.delete('env-shop-prod:svc-api');
            return answer(request);
        };

        (await remove(s, api, { confirm: 'API' })).assertSessionHasNoErrors();

        expect(await ExternalService.query().count()).toBe(0);
    });

    test('a delete that failed with a server error isn’t sent again and keeps the service', async () => {
        const s = await setup();
        const api = await imported(s, 'svc-api');
        s.railway.failNext('RailwayServiceDelete', 500).failNext('RailwayServiceDomainCreate', 500);

        (await remove(s, api, { confirm: 'API' })).assertSessionHasErrors({ railway: UNAVAILABLE });
        (await addDomain(s, await imported(s, 'svc-db'))).assertSessionHasErrors({ railway: UNAVAILABLE });

        expect(mutations(s.railway).map((call) => call.operation)).toEqual(['RailwayServiceDelete', 'RailwayServiceDomainCreate']);
        expect(await ExternalService.query().count()).toBe(2);
    });
});

describe('who can', () => {
    test('an account Railway stopped taking is refused before Railway is asked', async () => {
        const s = await setup();
        const web = await imported(s, 'svc-web');
        await s.integration.forceFill({ status: Integration.FAILING }).save();
        const calls = s.railway.calls.length;

        (await make(s, { ...SHOP, name: 'mailer', source: 'image', image: 'nginx:1.27' })).assertSessionHasErrors({ railway: FAILING });
        (await addDomain(s, web)).assertSessionHasErrors({ railway: FAILING });
        (await remove(s, web, { confirm: 'web' })).assertSessionHasErrors({ railway: FAILING });

        expect(s.railway.calls).toHaveLength(calls);
        expect(await ExternalService.query().count()).toBe(1);
    });

    test('a viewer can’t make, add a domain or delete', async () => {
        const s = await setup();
        const web = await imported(s, 'svc-web');
        const viewer = await UserFactory.new().create();
        await s.workspace.members().attach(viewer, { role: 'viewer' });
        const calls = s.railway.calls.length;

        (await make(s, { ...SHOP, name: 'mailer', source: 'image', image: 'nginx:1.27' }, viewer)).assertForbidden();
        (await addDomain(s, web, viewer)).assertForbidden();
        (await remove(s, web, { confirm: 'web' }, viewer)).assertForbidden();

        expect(s.railway.calls).toHaveLength(calls);
    });

    test('another workspace’s account or service, an account that isn’t Railway, or a service not from Railway, is not found', async () => {
        const s = await setup();
        const web = await imported(s, 'svc-web');
        const other = await WorkspaceFactory.new().create();
        const elsewhere = { ...s, workspace: other, owner: (await other.related<User>('owner'))! };
        const calls = s.railway.calls.length;

        (await make(elsewhere, { ...SHOP, name: 'mailer', source: 'image', image: 'nginx:1.27' })).assertNotFound();
        (await addDomain(elsewhere, web)).assertNotFound();
        (await remove(elsewhere, web, { confirm: 'web' })).assertNotFound();

        const tailscale = await s.workspace.integrations().create({
            provider: 'tailscale',
            label: 'Tailnet',
            credentials: { token: 'tskey-api-x' },
            fingerprint: Integration.fingerprintOf('tailscale', { token: 'tskey-api-x' }),
            meta: {},
            status: Integration.CONNECTED,
        });
        (await make({ ...s, integration: tailscale }, { ...SHOP, name: 'mailer', source: 'image', image: 'nginx:1.27' })).assertNotFound();

        const plain = await ExternalService.forceCreate({ workspace_id: s.workspace.id, name: 'Bucket', kind: 'storage' });
        (await addDomain(s, plain)).assertNotFound();
        (await remove(s, plain, { confirm: 'Bucket' })).assertNotFound();

        expect(s.railway.calls).toHaveLength(calls);
        expect(await ExternalService.query().count()).toBe(2);
    });

    test('the token never reaches the page, its props, the activity log, the services or the queued jobs', async () => {
        const s = await setup();
        (await make(s, { ...SHOP, name: 'mailer', source: 'image', image: 'nginx:1.27' })).assertSessionHasNoErrors();
        (await make(s, { ...SHOP, name: 'db', source: 'template', template: 'postgres' })).assertSessionHasNoErrors();
        (await addDomain(s, await named('mailer'))).assertSessionHasNoErrors();

        const show = (await actingAs(s.owner).get(accountUrl(s))).assertOk();
        for (const text of [
            show.getContent(),
            JSON.stringify(await deferredOnly(s.owner, accountUrl(s), show)),
            JSON.stringify(await Activity.query().get()),
            JSON.stringify(await ExternalService.query().get()),
            JSON.stringify(await RailwayService.query().get()),
            JSON.stringify(Queue.pushed(ImportRailwayTemplate)),
            JSON.stringify(Queue.pushed(RefreshRailwayService)),
        ]) {
            expect(text).not.toContain(FakeRailway.TOKEN);
        }
    });
});
