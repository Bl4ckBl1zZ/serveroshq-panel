/** tests/Feature/Mcp/DeployBuildToolsTest.php */
import crypto from 'node:crypto';
import { beforeEach, expect, test } from 'vitest';
import { Plan } from '@/server/enums/Plan';
import { Http, type FakeValue, type Request as ClientRequest } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { Workspace } from '@/server/models/Workspace';
import { MachineFactory, WorkspaceFactory } from '@tests/factories';
import { config, mcpCall, mcpKey } from '@tests/harness';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Bag = Record<string, any>;

beforeEach(() => {
    config({ 'mcp.groups': ['App\\Mcp\\Tools\\DeployTools'] });
});

async function buildToolsSetup(version = '0.1.1-pre.51', fakes: Record<string, FakeValue> = {}): Promise<[Workspace, Machine, string]> {
    config({ 'daemon.commands_enabled': true, 'daemon.gateway_internal_url': 'http://127.0.0.1:8090', 'daemon.gateway_secret': 'test-gateway-secret', 'services.github.token': null });
    Http.fake({
        '127.0.0.1:8090/*': Http.response({ queued: true }, 202),
        'api.github.com/repos/acme/shop': Http.response({ default_branch: 'main' }),
        'api.github.com/repos/acme/shop/commits/*': Http.response({ sha: 'c'.repeat(40) }),
        ...fakes,
        '*': Http.response(null, 404),
    });
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1', ip_address: '10.0.0.5' });
    await machine.forceFill({ uid: crypto.randomUUID(), last_seen_at: now(), daemon_version: version, facts: { docker_version: '27.1' }, inventory: { services: [] } }).save();

    return [workspace, machine, await mcpKey(workspace)];
}

const soleJob = async (column: string, value: string): Promise<Bag> => {
    const jobs = await DaemonJob.query().where(column, value).get();
    expect(jobs).toHaveLength(1);
    return (jobs[0].command as Bag).job;
};

test('deploy_template builds with Railpack or runs an image, with build settings', async () => {
    const [workspace, , key] = await buildToolsSetup();

    const railpack = await mcpCall(workspace, key, 'deploy_template', {
        machine: 'web-1',
        template: 'auto-build',
        repo: 'https://github.com/acme/shop',
        build: { start_command: 'python main.py', port: 8000 },
        env_flags: { TOKEN: 'runtime' },
        extra_env: { TOKEN: 'abc' },
    });
    expect(railpack.error, railpack.text).toBe(false);
    expect((railpack.data as Bag).port).toBe(8000);
    const job = await soleJob('service', 'shop');
    expect(job.build).toMatchObject({ method: 'railpack', start_command: 'python main.py' });
    expect(job.env).toMatchObject({ TOKEN: 'abc', PORT: '8000' });
    expect(job.build.args ?? {}).not.toHaveProperty('TOKEN');

    const image = await mcpCall(workspace, key, 'deploy_template', { machine: 'web-1', template: 'docker-image', image: 'ghcr.io/acme/api:1.4' });
    expect(image.error, image.text).toBe(false);
    expect((image.data as Bag).name).toBe('api');
    expect((await soleJob('service', 'api')).build).toMatchObject({ method: 'image', image: 'ghcr.io/acme/api:1.4' });

    const missing = await mcpCall(workspace, key, 'deploy_template', { machine: 'web-1', template: 'docker-image' });
    expect(missing.error).toBe(true);
    expect(missing.text).toContain('give image');
});

test('an older daemon is told to update for Railpack over MCP', async () => {
    const [workspace, , key] = await buildToolsSetup('0.1.1-pre.49');

    const old = await mcpCall(workspace, key, 'deploy_template', { machine: 'web-1', template: 'auto-build', repo: 'https://github.com/acme/shop' });
    expect(old.error).toBe(true);
    expect(old.text).toContain('too old to build an app without a Dockerfile');
});

test('update_app_settings fixes how a failed app builds, and get_app shows it', async () => {
    const [workspace, machine, key] = await buildToolsSetup();
    await DaemonJob.query().create({
        id: crypto.randomUUID(),
        machine_id: machine.id,
        user_id: workspace.owner_id,
        kind: 'deploy',
        service: 'shop',
        state: 'failed',
        error: { phase: 'health', message: 'health check failed: not accepting connections' },
        command: { job: { type: 'deploy', service: 'shop', repo: 'https://github.com/acme/shop', commit: 'a'.repeat(40), dockerfile: 'Dockerfile', port: 80, env: { A: '1' }, domains: [] } },
    });

    const app = await mcpCall(workspace, key, 'get_app', { machine: 'web-1', app: 'shop' });
    expect(app.error, app.text).toBe(false);
    const data = app.data as Bag;
    expect(data.build).toMatchObject({ method: 'dockerfile', port: 80 });
    expect(data.lastFailure.explanation.settings).toBe('port');
    expect(data.branch).toBe('main');

    const fixed = await mcpCall(workspace, key, 'update_app_settings', { machine: 'web-1', app: 'shop', build: { port: 8080, health: { expected_status: 0 } } });
    expect(fixed.error, fixed.text).toBe(false);
    expect((fixed.data as Bag).buildChanged).toEqual(['port', 'health']);
    const job = await soleJob('state', 'queued');
    expect(job.port).toBe(8080);
    expect(job.commit).toBe('a'.repeat(40));
    expect(job.health.expected_status).toBe(0);
});

test('redeploy_app builds from scratch on request, and deploy_new_version follows the app’s branch', async () => {
    const [workspace, machine, key] = await buildToolsSetup();
    await machine.forceFill({ app_settings: { shop: { branch: 'release' } } }).save();
    await DaemonJob.query().create({
        id: crypto.randomUUID(),
        machine_id: machine.id,
        user_id: workspace.owner_id,
        kind: 'deploy',
        service: 'shop',
        state: 'succeeded',
        command: { job: { type: 'deploy', service: 'shop', repo: 'https://github.com/acme/shop', commit: 'a'.repeat(40), dockerfile: 'Dockerfile', port: 80, env: [], domains: [] } },
    });

    const fresh = await mcpCall(workspace, key, 'redeploy_app', { machine: 'web-1', app: 'shop', no_cache: true });
    expect(fresh.error, fresh.text).toBe(false);
    expect((await soleJob('state', 'queued')).build.no_cache).toBe(true);
    await DaemonJob.query().where('state', 'queued').update({ state: 'succeeded' });

    const latest = await mcpCall(workspace, key, 'deploy_new_version', { machine: 'web-1', app: 'shop' });
    expect(latest.error, latest.text).toBe(false);
    expect(latest.data).toMatchObject({ ref: 'release', commit: 'c'.repeat(40) });
    Http.assertSent((request: ClientRequest) => request.url().includes('commits/release'));
});

test('detect_repository falls back to Railpack and says what Railpack sees', async () => {
    const sha = 'a'.repeat(40);
    const [workspace, , key] = await buildToolsSetup('0.1.1-pre.51', {
        'api.github.com/repos/acme/worker': Http.response({ default_branch: 'main' }),
        'api.github.com/repos/acme/worker/commits/main': Http.response({ sha }),
        [`api.github.com/repos/acme/worker/git/trees/${sha}`]: Http.response({ tree: [{ path: 'requirements.txt' }, { path: '.env.example' }] }),
        [`raw.githubusercontent.com/acme/worker/${sha}/requirements.txt`]: Http.response('celery\nredis'),
        [`raw.githubusercontent.com/acme/worker/${sha}/.env.example`]: Http.response('REDIS_URL=redis://localhost'),
    });

    const found = await mcpCall(workspace, key, 'detect_repository', { repository: 'acme/worker', machine: 'web-1' });
    expect(found.error, found.text).toBe(false);
    const data = found.data as Bag;
    expect(data).toMatchObject({ template: 'auto-build', framework: 'Python' });
    expect(data.railpack).toMatchObject({ language: 'Python', packageManager: 'pip' });
    expect(data.envExample.variables).toEqual([{ name: 'REDIS_URL', value: 'redis://localhost' }]);
});
