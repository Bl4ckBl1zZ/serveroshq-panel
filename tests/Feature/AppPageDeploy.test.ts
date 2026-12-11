/** tests/Feature/AppPageDeployTest.php */
import crypto from 'node:crypto';
import { expect, test } from 'vitest';
import { Http } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { Str } from '@/server/laravel/str';
import { Activity } from '@/server/models/Activity';
import { DaemonJob } from '@/server/models/DaemonJob';
import { DeploySource } from '@/server/models/DeploySource';
import type { Machine } from '@/server/models/Machine';
import type { Workspace } from '@/server/models/Workspace';
import { MachineFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config } from '@tests/harness';
import { fakeGateway, lastSentJob, ownerOf } from './AppsDeploy.helpers';

type Bag = Record<string, unknown>;

/** An app whose only deploy failed. */
async function failedApp(version = '0.1.1-pre.51', spec: Bag = {}): Promise<[Workspace, Machine, string, DaemonJob]> {
    fakeGateway(
        {
            'api.github.com/repos/acme/shop/commits/release': Http.response({ sha: 'f'.repeat(40) }),
            'api.github.com/repos/acme/shop/commits/v2.0': Http.response({ sha: '9'.repeat(40) }),
            '*': Http.response(null, 404),
        },
        { 'services.github.token': null },
    );
    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1' });
    await machine.forceFill({ uid: crypto.randomUUID(), last_seen_at: now(), daemon_version: version, app_settings: { shop: { branch: 'release' } } }).save();

    const job = await DaemonJob.query().create({
        id: crypto.randomUUID(),
        machine_id: machine.id,
        user_id: workspace.owner_id,
        kind: 'deploy',
        service: 'shop',
        state: 'failed',
        phase: 'health',
        finished_at: now(),
        error: { phase: 'health', message: 'health check failed: returned HTTP 404' },
        command: {
            timeout_secs: 1800,
            job: {
                type: 'deploy',
                service: 'shop',
                repo: 'https://github.com/acme/shop',
                commit: 'a'.repeat(40),
                dockerfile: 'Dockerfile',
                files: [],
                domains: ['shop.example.com'],
                port: 8080,
                env: { PORT: '8080', SECRET: 's3cret', NEXT_PUBLIC_API: 'https://api' },
                health: { path: '/', expected_status: 200, timeout_secs: 30, retries: 5 },
                ...spec,
            },
        },
    });

    return [workspace, machine, `${workspace.url()}/machines/${machine.id}/apps/shop`, job];
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const lastAppDeploy = (): Record<string, any> => lastSentJob()!;

const finishQueued = () => DaemonJob.query().where('state', 'queued').update({ state: 'succeeded' });

test('an app whose first deploy failed still has a page, with its settings and why it failed', async () => {
    const [workspace, machine] = await failedApp();
    const owner = await ownerOf(workspace);
    const url = workspace.url() + `/machines/${machine.id}/services/app:shop`;

    (await actingAs(owner).get(url))
        .assertOk()
        .assertInertia((page) =>
            page
                .component('workspace/ServiceShow')
                .where('service.missing', true)
                .where('service.key', 'app:shop')
                .where('deploy.source', 'git')
                .where('deploy.branch', 'release')
                .where('deploy.build.method', 'dockerfile')
                .where('deploy.build.port', 8080)
                .where('deploy.build.health.expectedStatus', 200)
                .where('deploy.lastFailure.phase', 'health')
                .where('deploy.lastFailure.explanation.settings', 'health')
                .where('deploy.build.variables.0', { name: 'NEXT_PUBLIC_API', build: true, runtime: true, from: null, auto: false })
                .where('deploy.can.deployLatest', true)
                .where('deploy.can.rebuild', true)
                .missing('deploy.build.variables.0.value'),
        );

    const page = await actingAs(owner).get(url);
    expect(page.getContent()).not.toContain('s3cret');

    // Once a deploy works, the port the daemon read from the image shows too.
    await DaemonJob.query().update({ state: 'succeeded', result: JSON.stringify({ container_port: 8080, proxy_note: 'shop is on 127.0.0.1:8080. No reverse proxy was installed or started.' }) });
    (await actingAs(owner).get(url)).assertInertia((page) =>
        page.where('deploy.detectedPort', 8080).where('deploy.lastFailure', null).where('deploy.proxyNote', 'shop is on 127.0.0.1:8080. No reverse proxy was installed or started.'),
    );
});

test('fixing the build settings of a failed app deploys it again with them, on the same commit', async () => {
    const [workspace, , url] = await failedApp();
    const owner = await ownerOf(workspace);

    (
        await actingAs(owner).putJson(`${url}/build`, {
            health: { expected_status: 0, start_period_secs: 30 },
            port: 3000,
            volumes: [{ name: 'uploads', path: '/app/storage' }],
            release_command: 'php artisan migrate --force',
        })
    )
        .assertAccepted()
        .assertJsonPath('changed', ['port', 'health', 'volumes', 'releaseCommand'])
        .assertJsonPath('deploy.deploying.state', 'queued');

    const job = lastAppDeploy();
    expect(job.commit).toBe('a'.repeat(40));
    expect(job.port).toBe(3000);
    expect(job.volumes).toEqual([{ name: 'uploads', path: '/app/storage' }]);
    expect(job.release_command).toBe('php artisan migrate --force');
    expect(job.health).toMatchObject({ expected_status: 0, start_period_secs: 30 });
    expect(job.env).toMatchObject({ PORT: '3000', SECRET: 's3cret' });
    expect(job.files['.env.production.local']).toBe('NEXT_PUBLIC_API="https://api"\n');
    expect((await Activity.query().where('action', 'app.build').sole()).meta).toMatchObject({ changed: ['port', 'health', 'volumes', 'releaseCommand'] });

    // While that deploys, another change waits.
    (await actingAs(owner).putJson(`${url}/build`, { port: 4000 })).assertStatus(409).assertJsonPath('error', 'shop is deploying now. Wait for it to finish, or stop waiting on it first.');
});

test('switching to Railpack drops the Dockerfile, and nothing changing deploys nothing', async () => {
    const [workspace, , url] = await failedApp();
    const owner = await ownerOf(workspace);

    (await actingAs(owner).putJson(`${url}/build`, { port: 8080 })).assertOk().assertJsonPath('jobId', null);

    (await actingAs(owner).putJson(`${url}/build`, { method: 'railpack', start_command: 'node server.js' })).assertAccepted();
    const job = lastAppDeploy();
    expect(job).not.toHaveProperty('dockerfile');
    expect(job.build).toMatchObject({ method: 'railpack', start_command: 'node server.js' });
    expect(job.env.HOST).toBe('0.0.0.0');
    expect(job.files).not.toHaveProperty(['.env.production.local']);

    (await actingAs(owner).putJson(`${url}/build`, { method: 'image' })).assertUnprocessable().assertJsonValidationErrors({ method: 'can’t switch to a prebuilt image' });
});

test('settings are changed one by one or pasted as a .env, and each says where it goes', async () => {
    const [workspace, , url] = await failedApp();
    const owner = await ownerOf(workspace);

    (
        await actingAs(owner).putJson(`${url}/env`, {
            dotenv: 'export DATABASE_URL="postgres://db/shop"\nSECRET=new',
            env_flags: { SECRET: 'runtime', NEXT_PUBLIC_API: 'build' },
        })
    )
        .assertAccepted()
        .assertJsonPath('changed', ['DATABASE_URL', 'SECRET', 'NEXT_PUBLIC_API']);
    const job = lastAppDeploy();
    expect(job.env).toEqual({ DATABASE_URL: 'postgres://db/shop', PORT: '8080', SECRET: 'new' });
    expect(Object.keys(job.env)).toEqual(['DATABASE_URL', 'PORT', 'SECRET']);
    expect(job.build.args).toEqual({ DATABASE_URL: 'postgres://db/shop', NEXT_PUBLIC_API: 'https://api' });
    expect((await Activity.query().where('action', 'app.variables').sole()).meta).toMatchObject({ names: ['DATABASE_URL', 'SECRET', 'NEXT_PUBLIC_API'] });
    await finishQueued();

    // Replacing with a pasted file removes what it leaves out.
    (await actingAs(owner).putJson(`${url}/env`, { dotenv: 'SECRET=newer', replace: true })).assertAccepted();
    expect(lastAppDeploy().env).toEqual({ PORT: '8080', SECRET: 'newer' });

    (await actingAs(owner).putJson(`${url}/env`, { set: { '1BAD': 'x' } })).assertUnprocessable().assertJsonValidationErrors('set');
    (await actingAs(owner).putJson(`${url}/env`, { dotenv: 'A="open' })).assertUnprocessable().assertJsonValidationErrors('dotenv');
});

test('an older daemon can’t split settings or take new build settings, and says to update', async () => {
    const [workspace, , url] = await failedApp('0.1.1-pre.49');
    const owner = await ownerOf(workspace);

    (await actingAs(owner).putJson(`${url}/env`, { set: { A: '1' }, env_flags: { A: 'build' } })).assertUnprocessable().assertJsonValidationErrors({ env_flags: 'too old' });
    (await actingAs(owner).putJson(`${url}/build`, { release_command: 'migrate' })).assertUnprocessable().assertJsonValidationErrors({ release_command: 'too old' });

    // What an older daemon reads still changes, with nothing new sent.
    (await actingAs(owner).putJson(`${url}/build`, { health: { path: '/health' } })).assertAccepted();
    expect(lastAppDeploy()).not.toHaveProperty('build');
    expect(lastAppDeploy()).not.toHaveProperty('network');
    expect(lastAppDeploy().health).toEqual({ path: '/health', expected_status: 200, timeout_secs: 30, retries: 5 });
});

test('deploying again takes the latest commit of the app’s branch, a commit asked for, or builds from scratch', async () => {
    const [workspace, , url] = await failedApp();
    const owner = await ownerOf(workspace);

    (await actingAs(owner).postJson(`${url}/redeploy`)).assertAccepted().assertJsonPath('commit', 'f'.repeat(40)).assertJsonPath('ref', 'release');
    expect(lastAppDeploy().commit).toBe('f'.repeat(40));
    await finishQueued();

    (await actingAs(owner).postJson(`${url}/redeploy`, { commit: 'v2.0' })).assertAccepted().assertJsonPath('commit', '9'.repeat(40));
    await finishQueued();

    (await actingAs(owner).postJson(`${url}/redeploy`, { latest: false, no_cache: true })).assertAccepted();
    expect(lastAppDeploy().build.no_cache).toBe(true);
    await finishQueued();

    // Building from scratch is for that one deploy only.
    (await actingAs(owner).putJson(`${url}/env`, { set: { X: '1' } })).assertAccepted();
    expect(lastAppDeploy().build).not.toHaveProperty('no_cache');
});

test('the app’s deploys are listed with where each came from, and one opens with its log', async () => {
    const [workspace, , url, failed] = await failedApp();
    const owner = await ownerOf(workspace);
    await failed.forceFill({ log: ['Step 1/3', 'health check failed'] }).save();
    (await actingAs(owner).postJson(`${url}/redeploy`, { latest: false })).assertAccepted();

    const list = (await actingAs(owner).getJson(`${url}/deploys`)).assertOk().assertJsonPath('more', false);
    expect(list.json('deploys')).toHaveLength(2);
    expect(list.json('deploys.0')).toMatchObject({ kind: 'deploy', state: 'queued', trigger: 'dashboard' });
    expect(list.json('deploys.1')).toMatchObject({ id: failed.id, state: 'failed', commit: 'a'.repeat(40) });
    expect(list.json('deploys.1.explanation.cause')).toContain('HTTP 404');

    (await actingAs(owner).getJson(`${url}/jobs/${failed.id}`)).assertOk().assertJsonPath('log', ['Step 1/3', 'health check failed']);
    (await actingAs(owner).getJson(`${url}/jobs/${crypto.randomUUID()}`)).assertNotFound();
});

test('deploying each push needs the GitHub app to see the repository, and an upload turns it off', async () => {
    const [workspace, machine, url] = await failedApp();
    const owner = await ownerOf(workspace);

    (await actingAs(owner).putJson(`${url}/settings`, { deploy_on_push: true })).assertUnprocessable().assertJsonValidationErrors({ deploy_on_push: 'needs GitHub connected' });

    const settings = structuredClone(machine.app_settings as Record<string, Bag>);
    settings.shop.deploy_on_push = true;
    await machine.forceFill({ app_settings: settings }).save();
    await DaemonJob.query().update({ state: 'succeeded' });
    const source = new DeploySource({ token: Str.random(48), filename: 'shop.zip', commit: 'b'.repeat(40), size: 10, received: 10, status: 'ready', expires_at: now().addDay() });
    await source.forceFill({ workspace_id: workspace.id, user_id: workspace.owner_id }).save();

    (await actingAs(owner).postJson(`${url}/versions`, { source: source.token })).assertAccepted().assertJsonPath('pushDeploysStopped', true);
    expect(((await machine.fresh())!.app_settings as Record<string, Bag>).shop.deploy_on_push).toBe(false);
});

test('a read-only volume is refused when the build settings are saved, saying whether any daemon release has them yet', async () => {
    const [workspace, machine, url] = await failedApp();
    const owner = await ownerOf(workspace);
    const save = async () => actingAs(owner).putJson(`${url}/build`, {
        volumes: [{ name: 'config', path: '/etc/app', read_only: true }],
    });

    // No release has them: updating can't help.
    config({ 'daemon.read_only_volumes_since': null });
    (await save()).assertUnprocessable()
        .assertJsonPath('errors.volumes.0', 'Read-only volumes aren’t available yet: no ServerOS daemon release has them.');

    // One does, but not this machine's.
    config({ 'daemon.read_only_volumes_since': '0.1.1-pre.99' });
    (await save()).assertUnprocessable()
        .assertJsonPath('errors.volumes.0', (m: string) => m.includes('daemon can’t mount a volume read-only yet') && m.includes('serverosd update'));
    expect(await DaemonJob.query().where('machine_id', machine.id).where('state', 'queued').exists()).toBe(false);

    // This machine's does.
    config({ 'daemon.read_only_volumes_since': '0.1.1-pre.51' });
    (await save()).assertAccepted();
    expect(lastAppDeploy().volumes).toEqual([{ name: 'config', path: '/etc/app', read_only: true }]);
});
