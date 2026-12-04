/** tests/Feature/HostedMachinesTest.php */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { MachineFactory, WorkspaceFactory } from '@tests/factories';
import { config, postJson } from '@tests/harness';
import { daemonCsr } from '@tests/Support/Daemon';
import { CreateJoinCommand } from '@/server/actions/Machines/CreateJoinCommand';
import { Artisan } from '@/server/console/kernel';
import { Plan } from '@/server/enums/Plan';
import { Http } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { Activity } from '@/server/models/Activity';
import { DaemonEnrolment } from '@/server/models/DaemonEnrolment';
import { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';

let caDir: string;

beforeEach(async () => {
    config({ 'daemon.gateway_internal_url': 'http://127.0.0.1:8090', 'daemon.gateway_secret': 'test-gateway-secret', 'daemon.install_ready': true });
    Http.fake({ '127.0.0.1:8090/*': Http.response({ ok: true }) });

    // Enrolling signs the daemon's certificate, so each test gets its own CA.
    caDir = path.join(os.tmpdir(), 'serveros-ca-test-' + randomBytes(5).toString('hex'));
    config({ 'daemon.ca_cert': caDir + '/ca.crt', 'daemon.ca_key': caDir + '/ca.key' });
    await Artisan.call('daemon:ca', { action: 'init' });
});

afterEach(() => fs.rmSync(caDir, { recursive: true, force: true }));

const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;

function hostedEnrol(token: string, hostname = 'sos-agents-1'): Record<string, unknown> {
    return {
        token,
        csr: daemonCsr(),
        daemon_version: 'v0.1.1-pre.24',
        protocol_majors: [1],
        facts: { hostname, os: 'ubuntu', interfaces: [] },
    };
}

/** A workspace on Essential with its one machine in use. */
async function hostedFullWorkspace(): Promise<Workspace> {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Essential).create();
    const limit = Math.trunc(workspace.machineLimit() ?? 0);
    for (let i = 0; i < limit; i++) {
        await MachineFactory.new().for(workspace).create();
    }
    expect(await workspace.canAddMachine()).toBe(false);

    return workspace;
}

test('a package’s machine joins without using the allowance, and doesn’t count towards it', async () => {
    const workspace = await hostedFullWorkspace();
    const owner = await ownerOf(workspace);
    const join = CreateJoinCommand.make();

    expect(await join.create(workspace, owner)).toBeNull();
    const joined = await join.create(workspace, owner, { hostedBy: 'serveros-agents' });
    expect(joined).not.toBeNull();
    expect(joined!.enrolment.hosted_by).toBe('serveros-agents');

    (await postJson('/api/daemon/enrol', hostedEnrol(joined!.token))).assertCreated();

    const machine = await Machine.query().where('hosted_by', 'serveros-agents').sole();
    expect(machine.workspace_id).toBe(workspace.id);
    expect(await workspace.countedMachines().count()).toBe(Math.trunc(workspace.machineLimit() ?? 0));
    expect((await workspace.billingSummary()).machineCount).toBe(Math.trunc(workspace.machineLimit() ?? 0));
    expect(await Activity.query().where('workspace_id', workspace.id).where('action', 'machine.connect').exists()).toBe(false);
});

test('a package’s machine can join again as the same record, with a fresh server behind it', async () => {
    const workspace = await hostedFullWorkspace();
    const owner = await ownerOf(workspace);
    const machine = new Machine({ name: 'ServerOS agents', ip_address: '0.0.0.0', provider: 'Latitude.sh', environment: 'production', services_count: 0 });
    machine.workspace().associate(workspace);
    machine.hosted_by = 'serveros-agents';
    await machine.save();
    const join = CreateJoinCommand.make();

    const first = (await join.create(workspace, owner, { hostedBy: 'serveros-agents', machine }))!;
    (await postJson('/api/daemon/enrol', hostedEnrol(first.token, 'sos-agents-a'))).assertCreated();
    const uid = (await machine.refresh()).uid;
    await machine.forceFill({ inventory: { services: [{ key: 'docker:old' }] }, disconnected_at: now() }).save();

    const second = (await join.create(workspace, owner, { hostedBy: 'serveros-agents', machine }))!;
    (await postJson('/api/daemon/enrol', hostedEnrol(second.token, 'sos-agents-b'))).assertCreated();

    await machine.refresh();
    expect(await Machine.query().where('hosted_by', 'serveros-agents').count()).toBe(1);
    expect(machine.name).toBe('ServerOS agents');
    expect(machine.uid).not.toBe(uid);
    expect(machine.inventory).toBeNull();
    expect(machine.disconnected_at).toBeNull();
    expect((await DaemonEnrolment.query().find(second.enrolment.id))!.machine_id).toBe(machine.id);
});

test('only a package’s own machine can be joined as again', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const own = await MachineFactory.new().for(workspace).create();

    await expect(CreateJoinCommand.make().create(workspace, await ownerOf(workspace), { hostedBy: 'serveros-agents', machine: own })).rejects.toBeInstanceOf(RuntimeException);
});
