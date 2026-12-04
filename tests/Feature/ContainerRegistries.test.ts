/** tests/Feature/ContainerRegistriesTest.php */
import crypto from 'node:crypto';
import { beforeEach, expect, test } from 'vitest';
import { db } from '@/server/db';
import { Plan } from '@/server/enums/Plan';
import { Http, type Request as HttpRequest } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { Activity } from '@/server/models/Activity';
import { ContainerRegistry } from '@/server/models/ContainerRegistry';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { DeployFailure } from '@/server/support/Deploys/DeployFailure';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, del, get, post } from '@tests/harness';

beforeEach(() => {
    config({ 'daemon.commands_enabled': true, 'daemon.gateway_internal_url': 'http://127.0.0.1:8090', 'daemon.gateway_secret': 'test-gateway-secret' });
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202) });
});

async function registryWorkspace(): Promise<[Workspace, string]> {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();

    return [workspace, workspace.url()];
}

async function registryMachine(workspace: Workspace, version = '0.1.1-pre.46'): Promise<Machine> {
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1' });
    await machine.forceFill({ uid: crypto.randomUUID(), last_seen_at: now(), daemon_version: version }).save();

    return machine;
}

function registryCommandsSent(): Record<string, unknown>[] {
    return Http.recorded()
        .map(([request]) => request as HttpRequest)
        .filter((request) => request.url().endsWith('/commands'))
        .map((request) => (JSON.parse(request.body()) as { command: { job: Record<string, unknown> } }).command.job);
}

async function ownerOf(workspace: Workspace): Promise<User> {
    return (await workspace.related<User>('owner'))!;
}

test('a registry login is added in settings with its password encrypted and never shown', () => registryLoginIsAddedInSettings());

export async function registryLoginIsAddedInSettings(): Promise<void> {
    const [workspace, base] = await registryWorkspace();
    const owner = await ownerOf(workspace);

    actingAs(owner);
    (await post(base + '/settings/registries', { host: 'https://ghcr.io/acme/shop', username: 'acme-bot', password: 'ghp_readpackages123' })).assertRedirect().assertSessionHasNoErrors();
    actingAs(owner);
    (await post(base + '/settings/registries', { host: 'index.docker.io', username: 'acme', password: 'dckr_pat_abc' })).assertSessionHasNoErrors();

    const ghcr = (await ContainerRegistry.query().where('host', 'ghcr.io').sole()) as ContainerRegistry;
    expect(ghcr.username).toBe('acme-bot');
    expect(ghcr.password).toBe('ghp_readpackages123');
    expect(await ContainerRegistry.query().where('host', 'docker.io').exists()).toBe(true);
    const stored = (await db().selectFrom('container_registries').select('password').execute()).map((row) => String(row.password));
    expect(stored.join(' ')).not.toContain('ghp_readpackages123');
    expect(JSON.stringify(ghcr.toArray())).not.toContain('ghp_readpackages123');

    actingAs(owner);
    const page = await get(base + '/settings/general');
    page.assertInertia((p) =>
        p
            .where('registries.0.host', 'docker.io')
            .where('registries.0.label', 'Docker Hub')
            .where('registries.1', (row: Record<string, unknown>) => row.host === 'ghcr.io' && row.username === 'acme-bot' && row.password === undefined),
    );
    expect(page.getContent()).not.toContain('ghp_readpackages123');
    expect(page.getContent()).not.toContain('dckr_pat_abc');

    // Adding the same registry again replaces its login.
    actingAs(owner);
    (await post(base + '/settings/registries', { host: 'ghcr.io', username: 'acme-ci', password: 'ghp_new' })).assertSessionHasNoErrors();
    const replaced = (await ContainerRegistry.query().where('host', 'ghcr.io').sole()) as ContainerRegistry;
    expect(replaced.username).toBe('acme-ci');
    expect(replaced.password).toBe('ghp_new');

    actingAs(owner);
    (await del(base + '/settings/registries/' + ghcr.id)).assertRedirect();
    expect(await ContainerRegistry.query().pluck('host')).toEqual(['docker.io']);
    expect(await Activity.query().where('workspace_id', workspace.id).where('action', 'like', 'registry.%').orderBy('id').pluck('action')).toEqual([
        'registry.add',
        'registry.add',
        'registry.update',
        'registry.remove',
    ]);
    expect(JSON.stringify(await Activity.query().pluck('meta'))).not.toContain('ghp_');
}

test('registry logins are checked, and only people who manage machines can change them', async () => {
    const [workspace, base] = await registryWorkspace();
    const owner = await ownerOf(workspace);

    actingAs(owner);
    (await post(base + '/settings/registries', { host: 'not a host!', username: 'a', password: 'b' })).assertSessionHasErrors('host');
    actingAs(owner);
    (await post(base + '/settings/registries', { host: 'ghcr.io', username: 'ac:me', password: 'b' })).assertSessionHasErrors('username');
    actingAs(owner);
    (await post(base + '/settings/registries', { host: 'ghcr.io', username: 'acme', password: '' })).assertSessionHasErrors('password');

    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: 'viewer' });
    actingAs(viewer);
    (await post(base + '/settings/registries', { host: 'ghcr.io', username: 'acme', password: 'x' })).assertForbidden();

    const other = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const theirs = (await other.containerRegistries().create({ host: 'ghcr.io', username: 'them', password: 'secret' })) as ContainerRegistry;
    actingAs(owner);
    (await del(base + '/settings/registries/' + theirs.id)).assertNotFound();
    expect(await ContainerRegistry.query().count()).toBe(1);
});

test('deploys carry the logins to the machine as they’re sent, and they’re never kept in the job', async () => {
    const [workspace] = await registryWorkspace();
    await workspace.containerRegistries().create({ host: 'ghcr.io', username: 'acme', password: 'ghp_secret' });
    const machine = await registryMachine(workspace);
    const queue = DaemonJobQueue.make();
    const owner = await ownerOf(workspace);

    const job = await queue.deploy(machine, owner, { type: 'deploy', service: 'shop', repo: 'https://example.com/acme/shop.git', commit: 'a'.repeat(40) });
    await queue.queue(machine, owner, 'discover', { type: 'discover' }, null);

    const [deploy, discover] = registryCommandsSent();
    expect(deploy.registries).toEqual([{ host: 'ghcr.io', username: 'acme', password: 'ghp_secret' }]);
    expect(discover).not.toHaveProperty('registries');
    expect(JSON.stringify(((await job.fresh()) as DaemonJob).command)).not.toContain('ghp_secret');
    expect(JSON.stringify(((await DaemonJob.query().get()) as DaemonJob[]).map((row) => row.toArray()))).not.toContain('ghp_secret');
});

test('an older daemon isn’t sent registry logins', async () => {
    const [workspace] = await registryWorkspace();
    await workspace.containerRegistries().create({ host: 'ghcr.io', username: 'acme', password: 'ghp_secret' });
    const machine = await registryMachine(workspace, '0.1.1-pre.45');

    await DaemonJobQueue.make().deploy(machine, await ownerOf(workspace), { type: 'deploy', service: 'shop', repo: 'https://example.com/acme/shop.git', commit: 'a'.repeat(40) });

    expect(registryCommandsSent()[0]).not.toHaveProperty('registries');
});

test('a private image that can’t be pulled points to the registry logins', () => {
    const privateImage = DeployFailure.fromError('build', 'docker compose up exited 1', [
        "Error response from daemon: pull access denied for acme/private, repository does not exist or may require 'docker login'",
    ])!;
    expect(privateImage.fix).toContain('Settings → General → Container registries');

    const rejected = DeployFailure.fromError('build', 'docker build exited 1', [
        'ERROR: failed to solve: ghcr.io/acme/base:1: failed to authorize: failed to fetch oauth token: unexpected status 401 Unauthorized',
    ])!;
    expect(rejected.cause).toBe('A registry turned down the login for an image the deploy needs.');
    expect(rejected.fix).toContain('Container registries');
});
