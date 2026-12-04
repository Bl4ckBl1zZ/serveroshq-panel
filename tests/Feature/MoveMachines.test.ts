/** tests/Feature/MoveMachinesTest.php */
import { expect, test } from 'vitest';
import { WorkspaceRole } from '@/server/enums/WorkspaceRole';
import { now } from '@/server/laravel/clock';
import { encrypt } from '@/server/laravel/encrypter';
import { Activity } from '@/server/models/Activity';
import { BackupDestination } from '@/server/models/BackupDestination';
import { Monitor } from '@/server/models/Monitor';
import type { User } from '@/server/models/User';
import { Workspace } from '@/server/models/Workspace';
import { WorkspaceStatusPage } from '@/server/models/WorkspaceStatusPage';
import { GoogleTeamAccess } from '@/server/support/Auth/GoogleTeamAccess';
import { Plan } from '@/server/enums/Plan';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, labelled, pestTest } from '@tests/harness';

async function ownerOf(workspace: Workspace): Promise<User> {
    return (await workspace.related<User>('owner'))!;
}

test('creating a workspace can move machines in, with their monitors and backups', async () => {
    const from = await WorkspaceFactory.new().create();
    const owner = await ownerOf(from);
    const web = await MachineFactory.new().for(from).create({ name: 'web' });
    const db = await MachineFactory.new().for(from).create({ name: 'db' });

    const destination = (await BackupDestination.query().forceCreate({
        workspace_id: from.id,
        name: 'S3',
        type: 's3',
        settings: { bucket: 'b' },
        status: 'ok',
    })) as BackupDestination;
    await web.forceFill({ backup_destination_id: destination.id }).save();
    await db.forceFill({ backup_destination_id: destination.id }).save();
    const monitor = (await Monitor.query().forceCreate({
        workspace_id: from.id,
        machine_id: web.id,
        name: 'site',
        type: 'http',
        url: 'https://example.com',
        interval_seconds: 60,
        timeout_seconds: 10,
    })) as Monitor;
    const page = (await WorkspaceStatusPage.query().forceCreate({ workspace_id: from.id, slug: 'from-status', title: 'Status', machines: [web.id, db.id] })) as WorkspaceStatusPage;

    (await actingAs(owner).getJson('/workspaces/movable-machines')).assertOk().assertJsonPath('workspaces.0.machines.1.name', 'web');

    (await actingAs(owner).post('/workspaces', { name: 'Client B', machines: [web.id] })).assertRedirect();

    const to = (await Workspace.query().where('name', 'Client B').sole()) as Workspace;
    expect((await web.refresh()).workspace_id).toBe(to.id);
    expect((await db.refresh()).workspace_id).toBe(from.id);
    expect((await monitor.refresh()).workspace_id).toBe(to.id);
    expect((await page.refresh()).machines).toEqual([db.id]);
    expect(db.backup_destination_id).toBe(destination.id);
    expect(((await BackupDestination.query().find(web.backup_destination_id)) as BackupDestination).workspace_id).toBe(to.id);
    expect(await Activity.query().where('workspace_id', to.id).where('action', 'machine.move_in').exists()).toBe(true);
});

test('machines from a workspace you cannot manage machines in are refused', async () => {
    const theirs = await MachineFactory.new().for(await WorkspaceFactory.new().create()).create();
    const user = await ownerOf(await WorkspaceFactory.new().create());

    (await actingAs(user).post('/workspaces', { name: 'Mine', machines: [theirs.id] })).assertSessionHasErrors('machines');
    expect(await Workspace.query().where('name', 'Mine').exists()).toBe(false);
});

test('a new workspace takes no more machines than its trial allows', async () => {
    const from = await WorkspaceFactory.new().create({ machine_limit_override: -1 });
    const machines = await MachineFactory.new()
        .for(from)
        .count(Plan.machineLimit(Workspace.TRIAL_PLAN) + 1)
        .create();

    (await actingAs(await ownerOf(from)).post('/workspaces', { name: 'Too many', machines: machines.map((m) => m.id) })).assertSessionHasErrors('machines');
});

pestTest(
    'only an owner can move a workspace’s machines out of it',
    labelled<[WorkspaceRole]>({
        "(App\\Enums\\WorkspaceRole Enum (Admin, 'admin'))": [WorkspaceRole.Admin],
        "(App\\Enums\\WorkspaceRole Enum (Member, 'member'))": [WorkspaceRole.Member],
        "(App\\Enums\\WorkspaceRole Enum (Viewer, 'viewer'))": [WorkspaceRole.Viewer],
    }),
    async (role: WorkspaceRole) => {
        const from = await WorkspaceFactory.new().create();
        const machine = await MachineFactory.new().for(from).create();
        const user = await UserFactory.new().create();
        await from.members().attach(user.id, { role });

        (await actingAs(user).getJson('/workspaces/movable-machines')).assertOk().assertJsonCount(0, 'workspaces');
        (await actingAs(user).post('/workspaces', { name: 'Mine', machines: [machine.id] })).assertSessionHasErrors('machines');

        expect((await machine.refresh()).workspace_id).toBe(from.id);
        expect(await Workspace.query().where('name', 'Mine').exists()).toBe(false);
    },
);

test('moving machines out needs the workspace’s two-factor requirement met', async () => {
    const from = await WorkspaceFactory.new().create({ require_two_factor: true });
    const machine = await MachineFactory.new().for(from).create();
    const owner = await ownerOf(from);

    (await actingAs(owner).getJson('/workspaces/movable-machines')).assertOk().assertJsonCount(0, 'workspaces');
    (await actingAs(owner).post('/workspaces', { name: 'Mine', machines: [machine.id] })).assertSessionHasErrors('machines');
    expect((await machine.refresh()).workspace_id).toBe(from.id);

    await owner.forceFill({ two_factor_secret: encrypt('secret'), two_factor_confirmed_at: now() }).save();
    (await actingAs(owner).post('/workspaces', { name: 'Mine', machines: [machine.id] })).assertRedirect();
    expect((await machine.refresh()).workspace_id).not.toBe(from.id);
});

test('a co-owner has to sign in with Google to move machines out of a workspace that requires it', async () => {
    const from = await WorkspaceFactory.new().create({ require_google_sign_in: true });
    await from.emailDomains().create({ domain: 'acme.com' });
    const machine = await MachineFactory.new().for(from).create();
    const coOwner = await UserFactory.new().create({ email: 'sam@acme.com' });
    await from.members().attach(coOwner.id, { role: WorkspaceRole.Owner });

    (await actingAs(coOwner).post('/workspaces', { name: 'Mine', machines: [machine.id] })).assertSessionHasErrors('machines');
    expect((await machine.refresh()).workspace_id).toBe(from.id);

    (
        await actingAs(coOwner)
            .withSession({ [GoogleTeamAccess.VIA]: 'google', [GoogleTeamAccess.HD]: 'acme.com' })
            .post('/workspaces', { name: 'Mine', machines: [machine.id] })
    ).assertRedirect();
    expect((await machine.refresh()).workspace_id).not.toBe(from.id);
});
