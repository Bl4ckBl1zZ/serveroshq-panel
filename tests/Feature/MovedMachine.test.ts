/** tests/Feature/MovedMachineTest.php */
import { randomUUID } from 'node:crypto';
import { beforeEach, expect, test } from 'vitest';
import { Plan } from '@/server/enums/Plan';
import { WorkspaceRole } from '@/server/enums/WorkspaceRole';
import { Http } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { encrypt } from '@/server/laravel/encrypter';
import { DiagnoseFix } from '@/server/jobs/DiagnoseFix';
import { AgentFix } from '@/server/models/AgentFix';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import { MaintenanceWindow } from '@/server/models/MaintenanceWindow';
import { PackageRollout } from '@/server/models/PackageRollout';
import { PackageRolloutMachine } from '@/server/models/PackageRolloutMachine';
import type { Project } from '@/server/models/Project';
import { ProjectLink } from '@/server/models/ProjectLink';
import { ProjectMachine } from '@/server/models/ProjectMachine';
import { ProjectNode } from '@/server/models/ProjectNode';
import type { Workspace } from '@/server/models/Workspace';
import { FixRunner } from '@/server/support/Fixes/FixRunner';
import { PackageRollouts } from '@/server/support/Machines/PackageRollouts';
import { ScheduledMaintenance } from '@/server/support/Maintenance/ScheduledMaintenance';
import { ProjectLinks } from '@/server/support/Projects/ProjectLinks';
import { ProjectNetwork } from '@/server/support/Projects/ProjectNetwork';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config } from '@tests/harness';
import { ownerOf, projectCommands } from './Projects.helpers';

beforeEach(() => {
    config({ 'daemon.commands_enabled': true, 'daemon.gateway_internal_url': 'http://127.0.0.1:8090', 'daemon.gateway_secret': 'test-gateway-secret' });
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202) });
});

async function movedOnline(workspace: Workspace, name: string): Promise<Machine> {
    const machine = await MachineFactory.new().for(workspace).create({ name, ip_address: `203.0.113.${2 + Math.floor(Math.random() * 249)}` });
    await machine.forceFill({ uid: randomUUID(), last_seen_at: now() }).save();

    return machine;
}

async function movedProject(): Promise<[Workspace, Machine, Machine, Project, ProjectNode, ProjectNode]> {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const web = await movedOnline(workspace, 'web');
    const db = await movedOnline(workspace, 'db');
    const project = (await workspace.projects().create({ name: 'Shop' })) as Project;
    const environment = await project.production();
    const app = (await project.nodes().create({ machine_id: web.id, environment_id: environment.id, name: 'shop', kind: 'app' })) as ProjectNode;
    const database = (await project.nodes().create({ machine_id: db.id, environment_id: environment.id, name: 'shop-db', kind: 'database', template: 'postgres' })) as ProjectNode;
    await project.links().create({ app_node_id: app.id, resource_node_id: database.id });
    for (const [machine, host, key] of [
        [web, 2, 'web-key'],
        [db, 3, 'db-key'],
    ] as [Machine, number, string][]) {
        await new ProjectMachine().forceFill({ project_id: project.id, machine_id: machine.id, host, listen_port: ProjectMachine.FIRST_PORT, public_key: key, state: 'up' }).save();
    }
    await DaemonJob.query().create({
        id: randomUUID(),
        machine_id: web.id,
        user_id: workspace.owner_id,
        kind: 'deploy',
        service: 'shop',
        state: 'succeeded',
        command: { job: { type: 'deploy', service: 'shop', repo: 'https://github.com/acme/shop', env: { APP_ENV: 'production' } } },
        result: [],
    });

    return [workspace, web, db, project, app, database];
}

test('moving a machine takes it out of its old workspace’s projects, fixes, rollouts and maintenance', async () => {
    const [workspace, web, db, , app, database] = await movedProject();
    const owner = await ownerOf(workspace);
    const fix = await AgentFix.query().create({ workspace_id: workspace.id, machine_id: web.id, state: 'needs_approval', actions: [] });
    const done = await AgentFix.query().create({ workspace_id: workspace.id, machine_id: web.id, state: 'fixed' });
    const rollout = await PackageRollout.query().create({ workspace_id: workspace.id, created_by: workspace.owner_id, name: 'curl', packages: [], mode: 'latest' });
    const target = await PackageRolloutMachine.query().create({ package_rollout_id: rollout.id, machine_id: web.id });
    const window = await MaintenanceWindow.query().create({
        workspace_id: workspace.id,
        machine_id: web.id,
        created_by: workspace.owner_id,
        starts_at: now().addDay(),
        ends_at: now().addDay().addHour(),
        action: 'reboot',
    });

    (await actingAs(owner).post('/workspaces', { name: 'Client B', machines: [web.id] })).assertRedirect();

    expect(await ProjectNode.query().find(app.id)).toBeNull();
    expect(await ProjectNode.query().find(database.id)).not.toBeNull();
    expect(await ProjectLink.query().exists()).toBe(false);
    expect(await ProjectMachine.query().pluck('machine_id')).toEqual([db.id]);
    expect((await fix.refresh()).state).toBe('error');
    expect((await done.refresh()).state).toBe('fixed');
    expect((await target.refresh()).state).toBe('skipped');
    expect((await window.refresh()).state).toBe('cancelled');

    const network = projectCommands().filter((c) => c.job.type === 'network');
    expect(network.find((c) => c.machine === web.uid)!.job.action).toBe('down');
    expect(network.find((c) => c.machine === db.uid)!.job.peers).toEqual([]);
});

test('the old workspace can’t act on a machine that moved through anything left pointing at it', async () => {
    const [workspace, web, , project, app] = await movedProject();
    const owner = await ownerOf(workspace);
    const member = await UserFactory.new().create();
    await member.forceFill({ two_factor_secret: encrypt('secret'), two_factor_confirmed_at: now() }).save();
    await workspace.members().attach(member, { role: WorkspaceRole.Member });
    const fix = await AgentFix.query().create({
        workspace_id: workspace.id,
        machine_id: web.id,
        state: 'needs_approval',
        actions: [{ type: 'restart', service: 'docker:shop', why: 'a' }],
    });
    const rollout = await PackageRollout.query().create({ workspace_id: workspace.id, created_by: workspace.owner_id, name: 'all', packages: [], mode: 'latest', state: 'running' });
    const target = await PackageRolloutMachine.query().create({ package_rollout_id: rollout.id, machine_id: web.id });
    const window = await MaintenanceWindow.query().create({
        workspace_id: workspace.id,
        machine_id: web.id,
        created_by: workspace.owner_id,
        starts_at: now().subMinute(),
        ends_at: now().addHour(),
        action: 'reboot',
    });

    await web.forceFill({ workspace_id: (await WorkspaceFactory.new().create()).id }).save();
    const before = await DaemonJob.query().count();

    (await actingAs(member).patch(`${workspace.url()}/projects/${project.uid}/nodes/${app.id}/settings`, { set: { X: 'y' } })).assertNotFound();
    await fix.load('machine');
    await expect(FixRunner.make().approve(fix, member)).rejects.toThrow('moved to another workspace');
    await PackageRollouts.make().advance(rollout);
    await ScheduledMaintenance.make().tick();
    await ProjectNetwork.make().sync(project, owner);
    const link = await ProjectLink.query().sole();
    await ProjectLinks.make().connect(link, owner);
    const diagnosing = await AgentFix.query().create({ workspace_id: workspace.id, machine_id: web.id, state: 'investigating' });
    await new DiagnoseFix(diagnosing.id).handle();

    expect(await DaemonJob.query().where('machine_id', web.id).where('kind', '!=', 'network').count()).toBe(1);
    const actions = (await DaemonJob.query().where('machine_id', web.id).where('kind', 'network').pluck<{ job?: { action?: string } }>('command')).map((command) => command?.job?.action);
    expect(actions).toEqual(['down']);
    expect(await DaemonJob.query().count()).toBeGreaterThan(before);
    expect((await fix.refresh()).state).toBe('needs_approval');
    expect((await link.refresh()).state).toBe('failed');
    expect((await diagnosing.refresh()).state).toBe('error');
    expect((await target.refresh()).state).toBe('skipped');
    expect((await window.refresh()).state).toBe('cancelled');
});
