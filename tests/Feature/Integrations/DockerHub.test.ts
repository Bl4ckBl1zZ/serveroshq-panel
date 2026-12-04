/** tests/Feature/Integrations/DockerHubTest.php */
import { beforeEach, expect, test } from 'vitest';
import { db } from '@/server/db';
import { Plan } from '@/server/enums/Plan';
import { Http } from '@/server/httpClient';
import { Cache } from '@/server/laravel/cache';
import { now } from '@/server/laravel/clock';
import { app } from '@/server/laravel/container';
import { RateLimiter } from '@/server/laravel/rateLimiter';
import { Str } from '@/server/laravel/str';
import { Activity } from '@/server/models/Activity';
import { ContainerImage } from '@/server/models/ContainerImage';
import { ContainerRegistry } from '@/server/models/ContainerRegistry';
import { DaemonJob } from '@/server/models/DaemonJob';
import { DockerHubApp } from '@/server/models/DockerHubApp';
import type { Integration } from '@/server/models/Integration';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { ActivityLine } from '@/server/support/Activity/ActivityLine';
import { ImageDeploy } from '@/server/support/Deploys/ImageDeploy';
import { ImageUpdates } from '@/server/support/Images/ImageUpdates';
import { HostResolver } from '@/server/support/Monitors/HostResolver';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, postJson, type TestResponse, matchArray } from '@tests/harness';
import { FakeDockerHub } from '@tests/Support/FakeDockerHub';
import { sentJobs, withDeferred } from './devnet.helpers';

type Row = Record<string, unknown>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const HUB_OLD = 'sha256:' + 'a1'.repeat(32);
const HUB_NEW = 'sha256:' + 'b2'.repeat(32);
const HUB_EDGE = 'sha256:' + 'c3'.repeat(32);

const owner = async (workspace: Workspace): Promise<User> => (await workspace.related<User>('owner'))!;

beforeEach(async () => {
    app.instance('sleep', { usleep: () => undefined });
    await Cache.flush();
    config({ 'app.url': 'https://panel.example.com', 'daemon.commands_enabled': true, 'daemon.gateway_internal_url': 'http://127.0.0.1:8090', 'daemon.gateway_secret': 'test-gateway-secret' });
    app.instance(
        HostResolver.KEY,
        new (class extends HostResolver {
            protected override async addresses(): Promise<string[]> {
                return ['93.184.215.14'];
            }
        })(),
    );
});

function hubFake(): FakeDockerHub {
    const hub = FakeDockerHub.install()
        .user('liam', FakeDockerHub.TOKEN, ['acme'])
        .repository('liam/notes', { latest: HUB_OLD }, false)
        .repository('acme/web', { latest: HUB_OLD, edge: HUB_EDGE }, true, {}, 3000)
        .repository('other/secret', { latest: HUB_OLD });
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202) });

    return hub;
}

async function hubConnect(workspace: Workspace, credentials: Record<string, string> = {}, as: User | null = null): Promise<TestResponse> {
    return actingAs(as ?? (await owner(workspace)))
        .from(workspace.url('/integrations'))
        .post(workspace.url('/integrations/connect/docker-hub'), { credentials: { username: 'liam', token: FakeDockerHub.TOKEN, organizations: 'acme', ...credentials } });
}

async function hubAccount(workspace: Workspace): Promise<Integration> {
    (await hubConnect(workspace)).assertSessionHasNoErrors();

    return workspace.integrations().where('provider', 'docker-hub').sole();
}

async function hubMachine(workspace: Workspace): Promise<Machine> {
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1' });
    await machine.forceFill({ uid: Str.uuid(), last_seen_at: now(), daemon_version: 'v0.1.1-pre.49', facts: { docker_version: '27.3.1' }, inventory: { services: [] } }).save();

    return machine;
}

async function hubMember(workspace: Workspace, role: string): Promise<User> {
    const user = await UserFactory.new().create();
    await workspace.members().attach(user, { role });

    return user;
}

/** The app as the machine reports it once the deploy worked. */
async function hubDeployed(machine: Machine, job: DaemonJob): Promise<void> {
    await job.forceFill({ state: 'succeeded', finished_at: now() }).save();
    const commit = String((job.command as Any).job.commit).slice(0, 12);
    await machine
        .forceFill({
            inventory: {
                services: [
                    {
                        key: 'docker:' + commit,
                        name: `serveros-${job.service}-${commit}`,
                        kind: 'container',
                        status: 'running',
                        details: { image: `serveros/${job.service}:${commit}`, image_id: 'sha256:' + '9'.repeat(64), image_digests: '' },
                    },
                ],
            },
        })
        .save();
}

async function hubDeploy(workspace: Workspace, machine: Machine, data: Row = {}): Promise<TestResponse> {
    return actingAs(await owner(workspace)).postJson(workspace.url(`/machines/${machine.id}/deploy/image`), {
        repository: 'acme/web',
        tag: 'latest',
        service: 'web',
        port: 3000,
        health_path: '/up',
        domain: 'web.example.com',
        extra_env: 'APP_ENV=production\n# a note\nGREETING=hi there',
        ...data,
    });
}

/** The page's props, deferred ones loaded. */
async function hubProps(user: User, url: string): Promise<Any> {
    const page = (await actingAs(user).get(url)).assertOk();

    return withDeferred(user, url, page);
}

async function hubPush(url: string, repository = 'acme/web', tag = 'latest'): Promise<TestResponse> {
    const [namespace, name] = repository.split('/');

    return postJson(new URL(url).pathname, {
        callback_url: 'https://registry.hub.docker.com/u/acme/web/hook/abc/',
        push_data: { pushed_at: 1764200000, pusher: 'liam', tag },
        repository: { repo_name: repository, name, namespace, is_private: true },
    });
}

async function deployed(workspace: Workspace, machine: Machine): Promise<void> {
    await hubDeployed(machine, await DaemonJob.query().findOrFail(String((await hubDeploy(workspace, machine)).json('jobId'))));
}

test('connecting Docker Hub checks the token, counts the repositories and keeps the token encrypted', async () => {
    const hub = hubFake();
    const workspace = await WorkspaceFactory.new().create();

    (await hubConnect(workspace, { username: 'Liam', organizations: 'acme, ACME' })).assertSessionHasNoErrors().assertRedirect();

    const account = await workspace.integrations().sole();
    expect(account.provider).toBe('docker-hub');
    expect(account.label).toBe('liam');
    expect(account.credentials).toEqual({ username: 'liam', token: FakeDockerHub.TOKEN, organizations: 'acme' });
    expect(account.meta).toMatchObject({ username: 'liam', organizations: 'acme', repositories: 2 });
    expect(String((await db().selectFrom('integrations').select('credentials').executeTakeFirst())?.credentials)).not.toContain(FakeDockerHub.TOKEN);
    expect(hub.calls[0].body).toEqual({ identifier: 'liam', secret: FakeDockerHub.TOKEN });
    expect(hub.called('hub.docker.com')).toEqual(expect.arrayContaining(['GET namespaces/liam/repositories', 'GET namespaces/acme/repositories']));
    expect(JSON.stringify(await Activity.query().pluck('meta'))).not.toContain(FakeDockerHub.TOKEN);

    const url = workspace.url('/integrations/' + account.id);
    (await actingAs(await owner(workspace)).get(url)).assertDontSee(FakeDockerHub.TOKEN);
    const props = await hubProps(await owner(workspace), url);
    expect(props.integration.summary).toBe('@liam · 2 repositories');
    expect(props.provider.capabilities[0].key).toBe('images');
    expect(props.dockerHub.login.state).toBe('linked');
    expect(props.dockerHub.total).toBe(2);
    expect(props.dockerHub.namespaces).toEqual([
        { name: 'liam', count: 1 },
        { name: 'acme', count: 1 },
    ]);
    expect(props.dockerHub.repositories[0].repository).toBe('acme/web');
    expect(JSON.stringify(props)).not.toContain(FakeDockerHub.TOKEN);

    (await actingAs(await owner(workspace)).post(workspace.url('/integrations/connect/docker-hub'), { credentials: { username: 'liam', token: FakeDockerHub.OTHER_TOKEN } })).assertSessionHasErrors({
        'credentials.token': 'Docker Hub is connected already. Disconnect it first to connect another account.',
    });
});

test('a token Docker Hub turns down, or an organization it can’t see, is never saved', async () => {
    hubFake();
    const workspace = await WorkspaceFactory.new().create();

    (await hubConnect(workspace, { token: 'fake-docker-hub-wrong-token' })).assertSessionHasErrors('credentials.token');
    (await hubConnect(workspace, { organizations: 'acme, other' })).assertSessionHasErrors({ 'credentials.organizations': 'Docker Hub can’t find the organization other, or this account can’t see it.' });
    (await hubConnect(workspace, { username: 'not a name' })).assertSessionHasErrors('credentials.username');

    expect(await workspace.integrations().count()).toBe(0);
    expect(await workspace.containerRegistries().count()).toBe(0);
});

test('connecting makes the docker.io registry login, or takes over the one for the same user, and disconnecting removes it', async () => {
    hubFake();
    const workspace = await WorkspaceFactory.new().create();
    await workspace.containerRegistries().create({ host: 'docker.io', username: 'liam', password: 'an-old-password' });

    const account = await hubAccount(workspace);

    const login = await workspace.containerRegistries().sole();
    expect(login.integration_id).toBe(account.id);
    expect(login.password).toBe(FakeDockerHub.TOKEN);
    expect((await Activity.query().where('action', 'registry.update').first())!.meta).toEqual({ username: 'liam', via: 'Docker Hub' });

    (await actingAs(await owner(workspace)).post(workspace.url(`/integrations/${account.id}/check`))).assertSessionHasNoErrors();
    expect(await workspace.containerRegistries().count()).toBe(1);
    expect(await Activity.query().where('action', 'registry.update').count()).toBe(1);

    const rows = (await actingAs(await owner(workspace)).get(workspace.url('/integrations'))).inertiaProps('connections') as Row[];
    expect(rows.filter((r) => r.key === 'docker-hub')).toHaveLength(0);
    expect(rows.filter((r) => r.key === 'integration-' + account.id)).toHaveLength(1);

    (await actingAs(await owner(workspace)).delete(workspace.url(`/integrations/${account.id}`), { confirm: 'liam' })).assertRedirect();
    expect(await workspace.containerRegistries().count()).toBe(0);
    expect(await Activity.query().where('action', 'registry.remove').exists()).toBe(true);
});

test('a registry login for another Docker Hub user is kept until someone picks this account for pulls', async () => {
    hubFake();
    const workspace = await WorkspaceFactory.new().create();
    await workspace.containerRegistries().create({ host: 'docker.io', username: 'ci-bot', password: 'bot-password' });

    const account = await hubAccount(workspace);
    const login = await workspace.containerRegistries().sole();
    expect(login.username).toBe('ci-bot');
    expect(login.integration_id).toBeNull();

    const props = await hubProps(await owner(workspace), workspace.url('/integrations/' + account.id));
    expect(props.dockerHub.login).toEqual({ state: 'other', username: 'ci-bot' });
    expect(props.usage[0]).toBe('Deploys pull from Docker Hub with the login for ci-bot saved in Settings, not this account.');
    const rows = (await actingAs(await owner(workspace)).get(workspace.url('/integrations'))).inertiaProps('connections') as Row[];
    expect(rows.find((r) => r.key === 'docker-hub')!.detail).toBe('Signed in as ci-bot');

    (await actingAs(await owner(workspace)).post(workspace.url(`/integrations/${account.id}/docker-hub/registry`))).assertRedirect();
    const fresh = (await login.fresh())!;
    expect(fresh.username).toBe('liam');
    expect(fresh.password).toBe(FakeDockerHub.TOKEN);
    expect(fresh.integration_id).toBe(account.id);
});

test('only people who manage machines connect Docker Hub or list its repositories', async () => {
    hubFake();
    const workspace = await WorkspaceFactory.new().create();
    const viewer = await hubMember(workspace, 'viewer');

    (await hubConnect(workspace, {}, viewer)).assertForbidden();
    await hubAccount(workspace);
    (await actingAs(viewer).getJson(workspace.url('/docker-hub/repositories'))).assertForbidden();
    (await actingAs(viewer).getJson(workspace.url('/docker-hub/tags?repository=acme/web'))).assertForbidden();
});

test('the deploy dialog lists the account’s and its organizations’ repositories, and each one’s tags with push dates and sizes', async () => {
    const hub = hubFake();
    const workspace = await WorkspaceFactory.new().create();

    (await actingAs(await owner(workspace)).getJson(workspace.url('/docker-hub/repositories'))).assertOk().assertJson({ connected: false, repositories: [] });

    const account = await hubAccount(workspace);
    const list = (await actingAs(await owner(workspace)).getJson(workspace.url('/docker-hub/repositories'))).assertOk();
    expect(list.json('account')).toEqual({ id: account.id, label: 'liam', username: 'liam' });
    expect((list.json('repositories') as Row[]).map((r) => r.repository)).toEqual(['acme/web', 'liam/notes']);
    expect(list.json('repositories.0')).toMatchObject({ namespace: 'acme', name: 'web', private: true, url: 'https://hub.docker.com/r/acme/web' });
    expect(JSON.stringify(list.json())).not.toContain(FakeDockerHub.TOKEN);

    const tags = (await actingAs(await owner(workspace)).getJson(workspace.url('/docker-hub/tags?repository=acme/web'))).assertOk().json('tags') as Row[];
    expect(tags.map((t) => t.name)).toEqual(['edge', 'latest']);
    expect(tags[1]).toMatchObject({ pushedAt: '2026-11-21T09:00:00.000000Z', size: 52_000_001, digest: HUB_OLD, platforms: ['linux/amd64'], port: 3000 });

    (await actingAs(await owner(workspace)).getJson(workspace.url('/docker-hub/tags?repository=other/secret'))).assertNotFound();
    expect(hub.called('hub.docker.com')).not.toContain('GET namespaces/other/repositories/secret/tags');
});

test('a tag deploys as an app: a Dockerfile pinned to the tag’s digest, the settings step’s port, health, domain and env, and the login sent but never stored', async () => {
    hubFake();
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const account = await hubAccount(workspace);
    const machine = await hubMachine(workspace);

    const response = (await hubDeploy(workspace, machine)).assertStatus(202);
    expect(response.json()).toMatchObject({ template: 'acme/web:latest', commit: ImageDeploy.commitOf(HUB_OLD), url: 'https://web.example.com', port: 3000 });

    const deploy = await DaemonJob.query().findOrFail(String(response.json('jobId')));
    const spec = (deploy.command as Any).job;
    matchArray(spec, {
        type: 'deploy',
        service: 'web',
        repo: '',
        commit: ImageDeploy.commitOf(HUB_OLD),
        files: { Dockerfile: 'FROM docker.io/acme/web:latest@' + HUB_OLD + '\n' },
        dockerfile: 'Dockerfile',
        env: { APP_ENV: 'production', GREETING: 'hi there' },
        domains: ['web.example.com'],
        port: 3000,
        health: { path: '/up', expected_status: 200, timeout_secs: 30, retries: 5 },
    });
    expect(spec).not.toHaveProperty('registries');

    const sent = sentJobs()[0];
    expect(sent.registries).toEqual([{ host: 'docker.io', username: 'liam', password: FakeDockerHub.TOKEN }]);
    expect(JSON.stringify(await DaemonJob.query().pluck('command'))).not.toContain(FakeDockerHub.TOKEN);
    const row = await DockerHubApp.query().sole();
    expect(row.integration_id).toBe(account.id);
    expect(row.repository).toBe('acme/web');
    expect(row.tag).toBe('latest');
    expect(row.digest).toBe(HUB_OLD);
    expect((await Activity.query().where('action', 'service.deploy').first())!.subject).toBe('web');

    await hubDeployed(machine, deploy);
    const props = await hubProps(await owner(workspace), workspace.url(`/machines/${machine.id}/services/app:web`));
    expect(props.app.service).toBe('web');
    expect(props.app.versions[0]).toMatchObject({ repo: 'acme/web:latest', commit: ImageDeploy.commitOf(HUB_OLD), live: true });
    expect(props.dockerHub).toMatchObject({ image: 'acme/web:latest', running: HUB_OLD, latest: HUB_OLD, behind: false, url: 'https://hub.docker.com/r/acme/web' });
    expect(props.dockerHub.push).toMatchObject({ on: false, available: true, url: null });

    (await hubDeploy(workspace, machine, { repository: 'other/secret' })).assertJsonValidationErrors({ repository: 'That repository isn’t in this Docker Hub account or its organizations.' });
    (await hubDeploy(workspace, machine, { tag: 'nope' })).assertJsonValidationErrors('tag');
    (await hubDeploy(workspace, machine, { extra_env: 'not a line' })).assertJsonValidationErrors({ extra_env: 'Line 1 should look like KEY=value.' });
    (await hubDeploy(workspace, machine, { port: null })).assertJsonValidationErrors('port');
});

test('redeploying on push gives the app its own webhook address, since Docker Hub’s API can’t add one, and a push of its tag redeploys it with the new digest', async () => {
    const hub = hubFake();
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    await hubAccount(workspace);
    const machine = await hubMachine(workspace);
    await deployed(workspace, machine);
    const settings = workspace.url(`/machines/${machine.id}/apps/web/docker-hub`);
    const before = hub.calls.length;

    const on = (await actingAs(await owner(workspace)).putJson(settings, { redeploy_on_push: true })).assertOk();
    const url = String(on.json('dockerHub.push.url'));
    const row = await DockerHubApp.query().sole();
    const prefix = 'https://panel.example.com/api/docker-hub/webhook/';
    expect(url.startsWith(prefix)).toBe(true);
    expect(url).toHaveLength(prefix.length + 40);
    expect(url.length).toBeLessThanOrEqual(255);
    expect(on.json('dockerHub.push.firstDeliveryAt')).toBeNull();
    expect(hub.calls.slice(before).filter((c) => c.method !== 'GET' && c.host === 'hub.docker.com')).toEqual([]);
    expect(String((await db().selectFrom('docker_hub_apps').select('hook_token').executeTakeFirst())?.hook_token)).not.toContain(url.split('/').pop()!);
    expect((await Activity.query().where('action', 'app.image_push_setting').first())!.meta).toEqual({ on: true, image: 'acme/web:latest' });

    (await postJson('/api/docker-hub/webhook/' + Str.random(40), {})).assertNotFound();
    (await hubPush(url, 'acme/api')).assertStatus(422).assertJson({ error: 'This address is for acme/web, not acme/api. Add it to that repository’s webhooks instead.' });
    (await hubPush(url, 'acme/web', 'edge')).assertOk().assertJson({ ignored: 'Only pushes of latest redeploy this app.' });
    (await postJson(new URL(url).pathname, { hello: 'world' })).assertStatus(422);
    expect((await row.fresh())!.first_delivery_at).not.toBeNull();
    expect(await DaemonJob.query().where('state', 'queued').count()).toBe(0);

    (await hubPush(url)).assertStatus(202).assertJson({ redeploying: 'web' });
    expect(await DaemonJob.query().where('state', 'queued').count()).toBe(0);

    hub.push('acme/web', 'latest', HUB_NEW);
    (await hubPush(url)).assertStatus(202);
    const redeploy = await DaemonJob.query().where('state', 'queued').sole();
    expect(redeploy.trigger).toBe('push');
    expect(redeploy.user_id).toBe(workspace.owner_id);
    matchArray((redeploy.command as Any).job, {
        commit: ImageDeploy.commitOf(HUB_NEW),
        files: { Dockerfile: 'FROM docker.io/acme/web:latest@' + HUB_NEW + '\n' },
        env: { APP_ENV: 'production', GREETING: 'hi there' },
        domains: ['web.example.com'],
    });
    const fresh = (await row.fresh())!;
    expect(fresh.last_push_digest).toBe(HUB_NEW);
    expect(fresh.digest).toBe(HUB_NEW);
    expect((await ActivityLine.describe(await Activity.query().where('action', 'app.image_pushed').sole(), false)).after).toBe(
        'because a new image of acme/web:latest was pushed (' + ImageDeploy.commitOf(HUB_NEW).slice(0, 7) + ')',
    );

    (await hubPush(url)).assertStatus(202);
    expect(await DaemonJob.query().where('state', 'queued').count()).toBe(1);

    (await actingAs(await owner(workspace)).putJson(settings, { redeploy_on_push: false })).assertOk().assertJsonPath('dockerHub.push.on', false);
    (await hubPush(url)).assertOk().assertJson({ ignored: 'Redeploying on push is off for this app.' });

    const renewed = (await actingAs(await owner(workspace)).putJson(settings, { redeploy_on_push: true, new_address: true })).json('dockerHub.push.url');
    expect(renewed).not.toBe(url);
    (await hubPush(url)).assertNotFound();
});

test('deliveries to one app’s webhook are limited to a few a minute', async () => {
    hubFake();
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    await hubAccount(workspace);
    const machine = await hubMachine(workspace);
    await deployed(workspace, machine);
    const url = String((await actingAs(await owner(workspace)).putJson(workspace.url(`/machines/${machine.id}/apps/web/docker-hub`), { redeploy_on_push: true })).json('dockerHub.push.url'));
    await RateLimiter.clear('docker-hub-push:' + (await DockerHubApp.query().sole()).id);

    for (let i = 0; i < 10; i++) {
        (await hubPush(url, 'acme/web', 'edge')).assertOk();
    }
    (await hubPush(url)).assertStatus(429);
});

test('only an app deployed from a Docker Hub image, with the account connected, can redeploy on push', async () => {
    hubFake();
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const account = await hubAccount(workspace);
    const machine = await hubMachine(workspace);
    await deployed(workspace, machine);
    const git = await DaemonJob.query().create({
        id: Str.uuid(),
        machine_id: machine.id,
        kind: 'deploy',
        service: 'shop',
        state: 'succeeded',
        command: { job: { type: 'deploy', service: 'shop', repo: 'https://github.com/acme/shop.git', commit: '1'.repeat(40) } },
    });

    (await actingAs(await owner(workspace)).putJson(workspace.url(`/machines/${machine.id}/apps/shop/docker-hub`), { redeploy_on_push: true })).assertNotFound();
    (await actingAs(await hubMember(workspace, 'viewer')).putJson(workspace.url(`/machines/${machine.id}/apps/web/docker-hub`), { redeploy_on_push: true })).assertForbidden();

    await actingAs(await owner(workspace)).delete(workspace.url(`/integrations/${account.id}`), { confirm: 'liam' });
    (await actingAs(await owner(workspace)).putJson(workspace.url(`/machines/${machine.id}/apps/web/docker-hub`), { redeploy_on_push: true })).assertJsonValidationErrors({
        redeploy_on_push: 'Connect Docker Hub in Integrations first.',
    });
    expect((await git.fresh())!.state).toBe('succeeded');
});

test('disconnecting stops every app redeploying on push and their webhook addresses stop working', async () => {
    hubFake();
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const account = await hubAccount(workspace);
    const machine = await hubMachine(workspace);
    await deployed(workspace, machine);
    const url = String((await actingAs(await owner(workspace)).putJson(workspace.url(`/machines/${machine.id}/apps/web/docker-hub`), { redeploy_on_push: true })).json('dockerHub.push.url'));

    const props = await hubProps(await owner(workspace), workspace.url('/integrations/' + account.id));
    expect(props.dependents).toEqual([
        'Deploys stop pulling private images from Docker Hub: the registry login goes with the account.',
        '1 app stops redeploying when a new image is pushed, and its webhook address stops working.',
    ]);
    expect(props.dockerHub.apps[0]).toMatchObject({ app: 'web', machine: 'web-1', redeploy: true, image: 'acme/web:latest' });
    expect(props.usage).toEqual(expect.arrayContaining(['1 app is deployed from an image here.', '1 app redeploys when a new image is pushed.']));

    (await actingAs(await owner(workspace)).delete(workspace.url(`/integrations/${account.id}`))).assertSessionHasErrors('confirm');
    (await actingAs(await owner(workspace)).delete(workspace.url(`/integrations/${account.id}`), { confirm: 'liam' })).assertRedirect();

    const row = await DockerHubApp.query().sole();
    expect(row.redeploy_on_push).toBe(false);
    expect(row.hook_key).toBeNull();
    expect(row.integration_id).toBeNull();
    (await hubPush(url)).assertNotFound();
});

test('the app page says when the tag has a newer image than the app runs, and Update now redeploys onto it', async () => {
    const hub = hubFake();
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    await hubAccount(workspace);
    const machine = await hubMachine(workspace);
    await deployed(workspace, machine);
    const page = workspace.url(`/machines/${machine.id}/services/app:web`);
    const update = workspace.url(`/machines/${machine.id}/apps/web/docker-hub/update`);

    (await actingAs(await owner(workspace)).postJson(update)).assertStatus(409).assertJson({ error: 'web already runs the newest image of acme/web:latest.' });

    hub.push('acme/web', 'latest', HUB_NEW);
    await Cache.flush();
    expect((await hubProps(await owner(workspace), page)).dockerHub).toMatchObject({
        behind: true,
        running: HUB_OLD,
        latest: HUB_NEW,
        pushedAt: '2026-11-21T09:00:00.000000Z',
        size: 52_000_001,
        updating: null,
    });

    const job = String((await actingAs(await owner(workspace)).postJson(update)).assertStatus(202).json('jobId'));
    const queued = await DaemonJob.query().findOrFail(job);
    expect((queued.command as Any).job.commit).toBe(ImageDeploy.commitOf(HUB_NEW));
    expect(queued.trigger).toBeNull();
    expect((await hubProps(await owner(workspace), page)).dockerHub.updating).toBe(job);
});

test('the image update checks see an app deployed from an image as behind its tag, and updating it from Updates redeploys it', async () => {
    const hub = hubFake();
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    await hubAccount(workspace);
    const machine = await hubMachine(workspace);
    await deployed(workspace, machine);
    await machine.refresh();

    expect(await ImageUpdates.make().check(machine)).toBe(0);
    let image = await ContainerImage.query().sole();
    expect(image.state).toBe('current');
    expect(image.image).toBe('acme/web:latest');

    hub.push('acme/web', 'latest', HUB_NEW);
    await Cache.flush();
    expect(await ImageUpdates.make().check(machine)).toBe(1);
    image = await ContainerImage.query().sole();
    expect(image.state).toBe('available');
    expect(image.remote_digest).toBe(HUB_NEW);

    const queued = (await actingAs(await owner(workspace)).postJson(workspace.url('/container-images/update'), { ids: [image.id] })).assertStatus(202).json('queued') as Row;
    const deploy = await DaemonJob.query().findOrFail(String(Object.values(queued)[0]));
    expect(deploy.kind).toBe('deploy');
    expect((deploy.command as Any).job.files).toEqual({ Dockerfile: 'FROM docker.io/acme/web:latest@' + HUB_NEW + '\n' });
    expect((await ImageUpdates.updating(await ContainerImage.query().sole()))?.id).toBe(deploy.id);
});

test('the Integrations page offers to connect Docker Hub, and its row says what works', async () => {
    hubFake();
    const workspace = await WorkspaceFactory.new().create();

    const page = await actingAs(await owner(workspace)).get(workspace.url('/integrations'));
    const row = (page.inertiaProps('integrations') as Row[]).find((r) => r.key === 'docker-hub') as Any;
    expect(row).toBeDefined();
    expect(row.action).toEqual({ label: 'Connect', connect: 'docker-hub' });
    expect(row.tags).toContain('Webhooks');
    const providers = page.inertiaProps('providers') as Any;
    expect(providers['docker-hub'].multiple).toBe(false);
    expect(providers['docker-hub'].fields[1].secret).toBe(true);

    const account = await hubAccount(workspace);
    const rows = (await actingAs(await owner(workspace)).get(workspace.url('/integrations'))).inertiaProps('connections') as Row[];
    expect(rows.find((r) => r.key === 'integration-' + account.id)!.detail).toBe('@liam · 2 repositories');
    expect((await ContainerRegistry.query().sole()).integration_id).toBe(account.id);
});
