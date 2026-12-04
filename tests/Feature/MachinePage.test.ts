/** tests/Feature/MachinePageTest.php */
import crypto from 'node:crypto';
import { test } from 'vitest';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs } from '@tests/harness';
import { WorkspaceRole } from '@/server/enums/WorkspaceRole';
import { Carbon } from '@/server/laravel/carbon';
import { now } from '@/server/laravel/clock';
import { Backup } from '@/server/models/Backup';
import { DaemonJob } from '@/server/models/DaemonJob';
import { MachinePackageUpdate } from '@/server/models/MachinePackageUpdate';
import { MachineSample } from '@/server/models/MachineSample';
import { ProjectNode } from '@/server/models/ProjectNode';
import type { Project } from '@/server/models/Project';
import type { User } from '@/server/models/User';

type Row = Record<string, unknown>;

test('the machine page gives the overview its day of usage, updates, backups and projects', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create({ cpu_percent: 34, memory_used_mb: 5017 });
    await machine
        .forceFill({
            updates_count: 3,
            security_updates_count: 1,
            updates_checked_at: now().subHours(1),
            backup_schedule: 'daily',
        })
        .save();
    await MachineSample.query().create({
        machine_id: machine.id,
        ts: Math.floor(now().getTimestamp() / 60) * 60,
        samples: 6,
        cpu: 78,
        cpu_max: 80,
        mem_used: 100,
        mem_max: 200,
        disk_percent: 40,
    });
    await MachinePackageUpdate.query().create({ machine_id: machine.id, name: 'curl', installed: '8.5.0-2', candidate: '8.5.0-3', security: false });
    await MachinePackageUpdate.query().create({ machine_id: machine.id, name: 'openssl', installed: '3.0.13-1', candidate: '3.0.13-2', security: true });
    await Backup.query().forceCreate({ machine_id: machine.id, service: 'docker:aaa', service_name: 'shop', trigger: 'scheduled', state: 'succeeded', bytes: 2048 });

    for (const name of ['Shop', 'Docs']) {
        const project = (await workspace.projects().create({ name })) as Project;
        for (const node of ['web', 'db']) {
            await new ProjectNode()
                .forceFill({ project_id: project.id, environment_id: (await project.production()).id, machine_id: machine.id, name: node, kind: 'app' })
                .save();
        }
    }

    const owner = await workspace.related<User>('owner');
    (await actingAs(owner).get(`${workspace.url()}/machines/${machine.id}`))
        .assertOk()
        .assertInertia((page) =>
            page
                .component('workspace/MachineShow')
                .where('day', (points: Row[]) => points.some((point) => point.cpu === 78))
                .where('live.cpu', 34)
                .where('live.memoryMb', 5017)
                .where('overview.projects', 2)
                .where('overview.updates.count', 3)
                .where('overview.updates.security', 1)
                .where('overview.updates.packages.0.name', 'openssl')
                .where('overview.updates.packages.0.security', true)
                .where('overview.updates.packages.1.name', 'curl')
                .where('overview.backup.schedule', 'daily')
                .where('overview.backups.0.serviceName', 'shop')
                .where('overview.backups.0.bytes', 2048)
                .missing('preview')
                .where('live.load', null)
                .where('live.networkIn', null)
                .where('traffic', null)
                .etc(),
        );
});

test('the machine page keeps another workspace’s backups and updates out', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create();
    const other = await MachineFactory.new().create();
    await MachinePackageUpdate.query().create({ machine_id: other.id, name: 'curl', installed: '1', candidate: '2', security: false });
    await Backup.query().forceCreate({ machine_id: other.id, service: 'docker:aaa', service_name: 'theirs', trigger: 'manual', state: 'succeeded' });

    const owner = await workspace.related<User>('owner');
    (await actingAs(owner).get(`${workspace.url()}/machines/${machine.id}`)).assertInertia((page) =>
        page.where('overview.updates.packages', []).where('overview.backups', []).where('overview.projects', 0).etc(),
    );
});

test('the machine page opens on its updates, backups, firewall and terminal tabs', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create();
    const url = `${workspace.url()}/machines/${machine.id}`;
    const owner = await workspace.related<User>('owner');

    for (const tab of ['/system-updates', '/backups', '/firewall', '/terminal']) {
        (await actingAs(owner).get(url + tab)).assertOk().assertInertia((page) => page.component('workspace/MachineShow').where('machine.id', machine.id).etc());
    }

    (await actingAs(owner).get(`${url}/elsewhere`)).assertNotFound();
});

test('opening a machine leaves deploy logs for the dialog', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create();
    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer.id, { role: WorkspaceRole.Viewer });
    const lines = Array.from({ length: 500 }, () => 'release step');
    const release = await DaemonJob.query().create({
        id: crypto.randomUUID(),
        machine_id: machine.id,
        kind: 'release',
        service: 'shop',
        state: 'succeeded',
        log: lines,
    });
    const failed = await DaemonJob.query().create({
        id: crypto.randomUUID(),
        machine_id: machine.id,
        kind: 'deploy',
        service: 'shop',
        state: 'failed',
        command: { job: [] },
        error: { message: 'docker: not found' },
        log: ['docker: not found'],
    });
    const console = await DaemonJob.query().create({
        id: crypto.randomUUID(),
        machine_id: machine.id,
        kind: 'service_exec',
        service: 'docker:abc',
        state: 'succeeded',
        command: { job: { command: 'cat .env' } },
        log: ['$ cat .env', 'SECRET=hunter2'],
    });
    const url = `${workspace.url()}/machines/${machine.id}`;
    const owner = await workspace.related<User>('owner');

    (await actingAs(owner).get(url)).assertOk().assertInertia((page) =>
        page
            .where('jobs', (jobs: Row[]) => {
                const logs = new Map(jobs.map((job) => [job.id, job.log]));
                const explanation = jobs.find((job) => job.id === failed.id)?.explanation as Row | null | undefined;

                return (
                    JSON.stringify(logs.get(console.id)) === JSON.stringify(['$ cat .env', 'SECRET=hunter2']) &&
                    logs.get(failed.id) === null &&
                    logs.get(release.id) === null &&
                    String(explanation?.cause ?? '').includes('Docker')
                );
            })
            .missing('templates')
            .etc(),
    );

    (await actingAs(owner).getJson(`${url}/jobs/${release.id}`)).assertOk().assertJsonPath('log', lines);

    (await actingAs(viewer).getJson(`${url}/jobs/${console.id}`)).assertNotFound();
    (await actingAs(viewer).get(url)).assertDontSee('hunter2');

    const other = await DaemonJob.query().create({
        id: crypto.randomUUID(),
        machine_id: (await MachineFactory.new().create()).id,
        kind: 'release',
        state: 'succeeded',
        log: ['elsewhere'],
    });
    (await actingAs(owner).getJson(`${url}/jobs/${other.id}`)).assertNotFound();
});

test('the machines list says when each machine was last backed up', async () => {
    const workspace = await WorkspaceFactory.new().create();
    // startOfSecond()
    const at = Carbon.createFromTimestamp(now().subDays(3).getTimestamp());
    await MachineFactory.new().for(workspace).create({ last_backup_at: at });
    await MachineFactory.new().for(workspace).create({ last_backup_at: null });

    const owner = await workspace.related<User>('owner');
    (await actingAs(owner).get(`${workspace.url()}/machines`)).assertInertia((page) =>
        page
            .component('workspace/Machines')
            .where('machines', (machines: Row[]) => JSON.stringify(machines.map((m) => m.lastBackupAt).filter(Boolean)) === JSON.stringify([at.toIso8601String()]))
            .etc(),
    );
});
