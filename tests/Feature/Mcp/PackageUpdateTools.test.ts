/** tests/Feature/Mcp/PackageUpdateToolsTest.php */
import crypto from 'node:crypto';
import { beforeEach, expect, test } from 'vitest';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { config, mcpCall as harnessMcpCall, mcpKey } from '@tests/harness';
import { Plan } from '@/server/enums/Plan';
import { Http } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { Activity } from '@/server/models/Activity';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import { PackageRollout } from '@/server/models/PackageRollout';
import type { Workspace } from '@/server/models/Workspace';
import { PackageUpdates } from '@/server/support/Machines/PackageUpdates';

type Bag = Record<string, any>;

const mcpCall = async (...args: Parameters<typeof harnessMcpCall>) => (await harnessMcpCall(...args)) as Bag;

beforeEach(() => {
    config({ 'mcp.groups': ['App\\Mcp\\Tools\\MachineTools'] });
});

async function packageToolsSetup(): Promise<[Workspace, Machine, Machine, string]> {
    config({ 'daemon.commands_enabled': true, 'daemon.gateway_internal_url': 'http://127.0.0.1:8090', 'daemon.gateway_secret': 'test-gateway-secret' });
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202) });

    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create({ name: 'Acme' });
    const machines: Machine[] = [];
    for (const [name, release] of [
        ['web-1', '24.04'],
        ['web-2', '22.04'],
    ]) {
        const machine = await MachineFactory.new().for(workspace).create({ name });
        await machine
            .forceFill({
                uid: crypto.randomUUID(),
                last_seen_at: now(),
                daemon_version: 'v0.1.1-pre.26',
                os_release: { id: 'ubuntu', version_id: release, pretty_name: `Ubuntu ${release} LTS` },
            })
            .save();
        const job = await DaemonJob.query().create({
            id: crypto.randomUUID(),
            machine_id: machine.id,
            kind: 'package_updates',
            state: 'succeeded',
            log: [],
            command: { job: { type: 'package_updates', apply: false } },
            finished_at: now(),
            result: {
                manager: 'apt',
                applied: false,
                reboot_required: name === 'web-2',
                held: name === 'web-1' ? ['nginx'] : [],
                packages: [
                    {
                        name: 'openssl',
                        installed: release === '24.04' ? '3.0.13-0ubuntu3.4' : '3.0.2-0ubuntu1.17',
                        candidate: release === '24.04' ? '3.0.13-0ubuntu3.5' : '3.0.2-0ubuntu1.18',
                        security: true,
                        arch: 'amd64',
                    },
                    ...(name === 'web-1' ? [{ name: 'curl', installed: '8.5.0-2ubuntu10.5', candidate: '8.5.0-2ubuntu10.6', security: false, arch: 'amd64' }] : []),
                ],
            },
        });
        await PackageUpdates.ingest(job);
        machines.push(machine);
    }

    return [workspace, machines[0], machines[1], await mcpKey(workspace)];
}

test('list_package_updates lists updates by package, with versions by OS release', async () => {
    const [workspace, one, , key] = await packageToolsSetup();

    const data = (await mcpCall(workspace, key, 'list_package_updates')).data;
    expect(data.summary).toMatchObject({ updates: 3, packages: 2, security: 2, machinesWithUpdates: 2, rebootRequired: 1, neverChecked: 0 });
    expect((data.packages as Bag[]).map((p) => p.name)).toStrictEqual(['openssl', 'curl', 'nginx']);
    expect(data.packages[0].versions).toHaveLength(2);
    expect((data.packages[0].versions as Bag[]).map((v) => v.osRelease).sort()).toStrictEqual(['ubuntu 22.04', 'ubuntu 24.04']);
    expect(data.packages[2].heldOn).toStrictEqual([{ id: one.id, name: 'web-1' }]);

    expect(((await mcpCall(workspace, key, 'list_package_updates', { security: true })).data.packages as Bag[]).map((p) => p.name)).toStrictEqual(['openssl']);
    expect(((await mcpCall(workspace, key, 'list_package_updates', { machine: 'web-2' })).data.packages as Bag[]).map((p) => p.name)).toStrictEqual(['openssl']);

    const row = ((await mcpCall(workspace, key, 'list_machines')).data.machines as Bag[]).find((m) => m.name === 'web-1')!;
    expect(row.osUpdates).toMatchObject({ waiting: 2, security: 1, rebootRequired: false, held: ['nginx'], complete: true });
    expect((await mcpCall(workspace, key, 'get_machine', { machine: 'web-2' })).data.osUpdates).toMatchObject({ waiting: 1, rebootRequired: true });
});

test('create_package_rollout shows its plan, needs the machine count to go ahead, and checks exact versions', async () => {
    const [workspace, one, , key] = await packageToolsSetup();

    const dry = await mcpCall(workspace, key, 'create_package_rollout', { packages: [{ name: 'openssl' }], confirm: '' });
    expect(dry.error).toBe(true);
    expect(dry.text).toContain('on 2 machines: web-1, web-2');
    expect(dry.text).toContain('“2 machines”');
    expect(await PackageRollout.query().count()).toBe(0);

    const exact = await mcpCall(workspace, key, 'create_package_rollout', { packages: [{ name: 'openssl', version: '3.0.13-0ubuntu3.5' }], mode: 'exact', confirm: '2 machines' });
    expect(exact.error).toBe(true);
    expect(exact.text).toContain('isn’t offered on web-2');

    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: 'viewer' });
    expect((await mcpCall(workspace, await mcpKey(workspace, viewer), 'create_package_rollout', { packages: [{ name: 'openssl' }], confirm: '2 machines' })).error).toBe(true);

    const made = await mcpCall(workspace, key, 'create_package_rollout', {
        packages: [{ name: 'openssl', version: '3.0.13-0ubuntu3.5' }],
        mode: 'exact',
        machines: [one.id],
        confirm: '1 machine',
        reboot: 'if_required',
    });
    expect(made.error).toBe(false);
    expect(made.data.rollout).toMatchObject({ state: 'running', mode: 'exact', reboot: 'if_required', total: 1, running: 1 });
    expect(await DaemonJob.query().where('kind', 'package_install_versions').where('machine_id', one.id).exists()).toBe(true);
    expect(await Activity.query().where('action', 'updates.rollout').value('meta')).toMatchObject({ via: 'mcp', machines: 1, mode: 'exact' });

    const id = made.data.rollout.id;
    const got = (await mcpCall(workspace, key, 'get_package_rollout', { rollout: id })).data.rollout;
    expect(got.machines[0]).toMatchObject({ name: 'web-1', state: 'running' });
    expect((await mcpCall(workspace, key, 'get_package_rollout')).data.rollouts[0].id).toBe(id);
    expect((await mcpCall(workspace, key, 'get_package_rollout', { rollout: 999999 })).text).toContain('No rollout #999999');
});
