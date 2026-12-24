/** tests/Feature/DeploymentsPageTest.php */
import { expect, test } from 'vitest';
import type { Carbon } from '@/server/laravel/carbon';
import { now } from '@/server/laravel/clock';
import { config } from '@/server/laravel/config';
import { Str } from '@/server/laravel/str';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, get } from '@tests/harness';

const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;

async function deploymentJob(machine: Machine, kind: string, service: string, at: Carbon, extra: Record<string, unknown> = {}): Promise<DaemonJob> {
    return DaemonJob.query().create({
        id: Str.uuid(),
        machine_id: machine.id,
        user_id: (await machine.related<Workspace>('workspace'))!.owner_id,
        kind,
        service,
        state: 'succeeded',
        command: { job: { type: kind, service, repo: 'https://github.com/acme/' + service, commit: 'a'.repeat(40) } },
        created_at: at,
        updated_at: at,
        ...extra,
    });
}

test('a member sees every deploy and rollback in the workspace, newest first', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const web = await MachineFactory.new().for(workspace).create({ name: 'web-1', service_labels: { 'app:shop': 'Shop front' } });
    const db = await MachineFactory.new().for(workspace).create({ name: 'web-2' });

    const first = await deploymentJob(web, 'deploy', 'shop', now().subDay(), { finished_at: now().subDay().addSeconds(90) });
    const failed = await deploymentJob(db, 'deploy', 'blog', now().subHours(2), { state: 'failed', error: { message: 'Build failed' } });
    const rollback = await deploymentJob(web, 'rollback', 'shop', now().subHour(), { result: { commit: 'b'.repeat(40) } });

    const member = await UserFactory.new().create({ name: 'Sam Lee' });
    await workspace.members().attach(member, { role: 'member' });

    const response = (await actingAs(member).get(workspace.url('/deployments'))).assertOk();
    response.assertInertia((page) => page
        .component('workspace/Deployments')
        .where('workspace.slug', workspace.slug)
        .where('limit', 100)
        .has('deploys', 3)
        .missing('deploys.0.command'));
    expect(response.inertiaProps('deploys')).toMatchObject([
        {
            id: rollback.id,
            kind: 'rollback',
            service: 'shop',
            name: 'Shop front',
            machine: { id: web.id, name: 'web-1' },
            commit: 'b'.repeat(40),
            by: (await ownerOf(workspace)).name,
        },
        { id: failed.id, state: 'failed', message: 'Build failed', name: 'blog', machine: { id: db.id, name: 'web-2' } },
        { id: first.id, kind: 'deploy', durationSecs: 90 },
    ]);

    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: 'viewer' });
    (await actingAs(viewer).get(workspace.url('/deployments'))).assertOk();
});

test('other kinds of jobs, agent machines and other workspaces’ deploys are left out', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1' });
    const mine = await deploymentJob(machine, 'deploy', 'shop', now().subMinute());
    await deploymentJob(machine, 'service_action', 'docker:shop', now());
    await deploymentJob(machine, 'scale', 'shop', now());
    await deploymentJob(machine, 'service_exec', 'docker:shop', now());
    await deploymentJob(await MachineFactory.new().for(workspace).create({ hosted_by: 'serveros-agents' }), 'deploy', 'agent', now());

    const other = await WorkspaceFactory.new().create();
    const theirs = await MachineFactory.new().for(other).create({ name: 'theirs-1' });
    await deploymentJob(theirs, 'deploy', 'secret', now());
    await deploymentJob(theirs, 'rollback', 'secret', now());

    const owner = await ownerOf(workspace);
    const response = (await actingAs(owner).get(workspace.url('/deployments'))).assertOk();
    response.assertInertia((page) => page.component('workspace/Deployments').has('deploys', 1).where('deploys.0.id', mine.id));

    (await actingAs(owner).get(other.url('/deployments'))).assertForbidden();
});

test('an empty workspace gets an empty list', async () => {
    const workspace = await WorkspaceFactory.new().create();

    (await actingAs(await ownerOf(workspace)).get(workspace.url('/deployments')))
        .assertOk()
        .assertInertia((page) => page.component('workspace/Deployments').has('deploys', 0));
});

test('guests are sent to sign in', async () => {
    const workspace = await WorkspaceFactory.new().create();

    (await get(workspace.url('/deployments'))).assertRedirect(String(config('app.url')).replace(/\/+$/, '') + '/login');
});
