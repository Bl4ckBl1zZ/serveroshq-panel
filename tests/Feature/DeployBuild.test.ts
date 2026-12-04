/** tests/Feature/DeployBuildTest.php */
import crypto from 'node:crypto';
import { expect, test } from 'vitest';
import { Http } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { Workspace } from '@/server/models/Workspace';
import { AppDeploys } from '@/server/support/Deploys/AppDeploys';
import { BuildSettings } from '@/server/support/Deploys/BuildSettings';
import { DeployOnPush } from '@/server/support/Deploys/DeployOnPush';
import { MachineFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs } from '@tests/harness';
import { fakeGateway, lastSentJob, ownerOf } from './AppsDeploy.helpers';

async function buildMachine(version = '0.1.1-pre.51'): Promise<[Workspace, Machine, string]> {
    fakeGateway(
        {
            'api.github.com/repos/acme/shop': Http.response({ default_branch: 'main' }),
            'api.github.com/repos/acme/shop/commits/*': Http.response({ sha: 'c'.repeat(40) }),
            '*': Http.response(null, 404),
        },
        { 'services.github.token': null },
    );

    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1', ip_address: '203.0.113.7' });
    await machine.forceFill({ uid: crypto.randomUUID(), last_seen_at: now(), daemon_version: version, facts: { docker_version: '27.1' } }).save();

    return [workspace, machine, `${workspace.url()}/machines/${machine.id}/deploy`];
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function lastSentDeploy(): Record<string, any> {
    const job = lastSentJob();
    expect(job).not.toBeNull();

    return job!;
}

test('a repository with nothing ServerOS knows builds with Railpack, with a working address and a forgiving health check', async () => {
    const [workspace, machine, url] = await buildMachine();

    (
        await actingAs(await ownerOf(workspace)).postJson(url, {
            template: 'auto-build',
            service: 'shop',
            repo: 'https://github.com/acme/shop',
            branch: 'main',
            extra_env: "export SECRET=\"two\\nlines\"\nNEXT_PUBLIC_API='https://api.example.com' # the API\nBUILD_ONLY=1",
            env_flags: { SECRET: 'runtime', BUILD_ONLY: 'build' },
        })
    )
        .assertAccepted()
        .assertJsonPath('domain', 'shop.203-0-113-7.sslip.io')
        .assertJsonPath('appUrl', workspace.url(`/machines/${machine.id}/services/app:shop`));

    const job = lastSentDeploy();
    expect(job).toMatchObject({
        repo: 'https://github.com/acme/shop',
        commit: 'c'.repeat(40),
        port: 3000,
        network: 'serveros',
        domains: ['shop.203-0-113-7.sslip.io'],
    });
    expect(job.health).toEqual({ path: '/', expected_status: 0, timeout_secs: 10, retries: 5, start_period_secs: 60, interval_secs: 3 });
    expect(job).not.toHaveProperty('dockerfile');
    expect(job.build).toMatchObject({ method: 'railpack', submodules: true, lfs: true });
    expect(job.env).toMatchObject({ SECRET: 'two\nlines', NEXT_PUBLIC_API: 'https://api.example.com', PORT: '3000', HOST: '0.0.0.0' });
    expect(job.env).not.toHaveProperty('BUILD_ONLY');
    for (const key of ['BUILD_ONLY', 'NEXT_PUBLIC_API', 'PORT']) expect(job.build.args).toHaveProperty(key);
    expect(job.build.args).not.toHaveProperty('SECRET');

    // The branch it came from is the one it follows from now on.
    expect(DeployOnPush.setting((await machine.fresh())!, 'shop').branch).toBe('main');
});

test('a prebuilt image runs with nothing fetched, its port read from the image', async () => {
    const [workspace, , url] = await buildMachine();

    (
        await actingAs(await ownerOf(workspace)).postJson(url, {
            template: 'docker-image',
            service: 'api',
            free_address: false,
            build: { image: 'ghcr.io/acme/api:1.4', volumes: [{ name: 'data', path: '/data' }], release_command: 'bin/migrate' },
        })
    )
        .assertAccepted()
        .assertJsonPath('port', null);

    const job = lastSentDeploy();
    expect(job.repo).toBe('');
    expect(job.commit).toBe(BuildSettings.imageCommit('ghcr.io/acme/api:1.4'));
    expect(job.port).toBeNull();
    expect(job.domains).toEqual([]);
    expect(job.volumes).toEqual([{ name: 'data', path: '/data' }]);
    expect(job.release_command).toBe('bin/migrate');
    expect(job.build).toMatchObject({ method: 'image', image: 'ghcr.io/acme/api:1.4' });
    expect(job.env).not.toHaveProperty('PORT');
    expect(AppDeploys.isApp(((await DaemonJob.query().sole()).command as Record<string, unknown>).job)).toBe(true);
});

test('your own Dockerfile leaves the port to its EXPOSE, can turn the health check off, and builds a stage', async () => {
    const [workspace, , url] = await buildMachine();

    (
        await actingAs(await ownerOf(workspace)).postJson(url, {
            template: 'custom-dockerfile',
            service: 'web',
            repo: 'https://github.com/acme/shop',
            commit: 'd'.repeat(40),
            build: { port: null, dockerfile: 'docker/web.Dockerfile', target: 'production', health: { enabled: false } },
        })
    ).assertAccepted();

    const job = lastSentDeploy();
    expect(job.port).toBeNull();
    expect(job.health).toBeNull();
    expect(job.dockerfile).toBe('docker/web.Dockerfile');
    expect(job.build).toMatchObject({ method: 'dockerfile', target: 'production' });
});

test('a framework’s known health route still has to answer 200, with time to boot', async () => {
    const [workspace, , url] = await buildMachine();

    (
        await actingAs(await ownerOf(workspace)).postJson(url, {
            template: 'laravel',
            service: 'blog',
            repo: 'https://github.com/acme/shop',
            commit: 'd'.repeat(40),
            free_address: false,
        })
    ).assertAccepted();

    expect(lastSentDeploy().health).toMatchObject({ path: '/up', expected_status: 200, start_period_secs: 60 });
    expect(lastSentDeploy().dockerfile).toBe('.serveros/Dockerfile');
});

test('an older daemon gets the deploy it always did, and is told to update for what’s new', async () => {
    const [workspace, , url] = await buildMachine('0.1.1-pre.49');
    const owner = await ownerOf(workspace);

    (await actingAs(owner).postJson(url, { template: 'custom-dockerfile', service: 'web', repo: 'https://github.com/acme/shop', commit: 'd'.repeat(40) }))
        .assertAccepted()
        .assertJsonPath('domain', null);
    const job = lastSentDeploy();
    for (const key of ['build', 'network', 'volumes']) expect(job).not.toHaveProperty(key);
    expect(job.port).toBe(80);
    expect(job.health).toEqual({ path: '/', expected_status: 200, timeout_secs: 30, retries: 5 });

    (await actingAs(owner).postJson(url, { template: 'auto-build', service: 'shop', repo: 'https://github.com/acme/shop', commit: 'd'.repeat(40) }))
        .assertUnprocessable()
        .assertJsonValidationErrors({ template: 'too old to build an app without a Dockerfile' });
    (
        await actingAs(owner).postJson(url, {
            template: 'custom-dockerfile',
            service: 'web2',
            repo: 'https://github.com/acme/shop',
            commit: 'd'.repeat(40),
            build: { volumes: [{ name: 'data', path: '/data' }] },
        })
    )
        .assertUnprocessable()
        .assertJsonValidationErrors({ 'build.volumes': 'too old' });
});

test('two apps on one machine can’t share a domain, and a Compose file with no port can’t have one', async () => {
    const [workspace, machine, url] = await buildMachine();
    const owner = await ownerOf(workspace);
    await DaemonJob.query().create({
        id: crypto.randomUUID(),
        machine_id: machine.id,
        kind: 'deploy',
        service: 'shop',
        state: 'succeeded',
        command: { job: { type: 'deploy', service: 'shop', repo: 'https://github.com/acme/shop', commit: 'a'.repeat(40), domains: ['shop.example.com'] } },
    });
    await machine.forceFill({ inventory: { services: [{ key: 'docker:abc', name: 'serveros-shop-aaaaaaaaaaaa', status: 'running', details: [] }] } }).save();

    (
        await actingAs(owner).postJson(url, {
            template: 'custom-dockerfile',
            service: 'other',
            repo: 'https://github.com/acme/shop',
            commit: 'd'.repeat(40),
            domain: 'shop.example.com',
        })
    )
        .assertUnprocessable()
        .assertJsonValidationErrors({ domain: 'already shop’s domain' });
    (await actingAs(owner).getJson(`${url}/taken`))
        .assertJsonPath('domains', [{ domain: 'shop.example.com', app: 'shop' }])
        .assertJsonPath('canDeployBuild', true)
        .assertJsonPath('docker', { installed: true, canInstall: false });

    // The same app keeps its own domain.
    (
        await actingAs(owner).postJson(url, {
            template: 'custom-dockerfile',
            service: 'shop',
            repo: 'https://github.com/acme/shop',
            commit: 'd'.repeat(40),
            domain: 'shop.example.com',
        })
    ).assertAccepted();

    (
        await actingAs(owner).postJson(url, {
            template: 'compose-file',
            service: 'stack',
            repo: 'https://github.com/acme/shop',
            commit: 'd'.repeat(40),
            domain: 'stack.example.com',
        })
    )
        .assertUnprocessable()
        .assertJsonValidationErrors({ port: 'doesn’t publish a port' });
});

test('a pasted .env that doesn’t parse says which line', async () => {
    const [workspace, , url] = await buildMachine();

    (
        await actingAs(await ownerOf(workspace)).postJson(url, {
            template: 'auto-build',
            service: 'shop',
            repo: 'https://github.com/acme/shop',
            commit: 'd'.repeat(40),
            extra_env: 'OK=1\nnot a setting',
        })
    )
        .assertUnprocessable()
        .assertJsonValidationErrors({ extra_env: 'Line 2 should look like NAME=value.' });
});
