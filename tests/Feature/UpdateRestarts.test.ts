/** tests/Feature/UpdateRestartsTest.php */
import crypto from 'node:crypto';
import { expect, test } from 'vitest';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, deleteJson, get, getJson, mcpCall, mcpKey, postJson, putJson, travel, travelTo, withHeaders } from '@tests/harness';
import { Plan } from '@/server/enums/Plan';
import { Http } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { Activity } from '@/server/models/Activity';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import { MachinePackageUpdate } from '@/server/models/MachinePackageUpdate';
import { PackageRollout } from '@/server/models/PackageRollout';
import { PackageRolloutMachine } from '@/server/models/PackageRolloutMachine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { MachinePolicies } from '@/server/support/Machines/MachinePolicies';
import { PackageRollouts } from '@/server/support/Machines/PackageRollouts';
import { PackageUpdates } from '@/server/support/Machines/PackageUpdates';

type Bag = Record<string, unknown>;

async function urWorkspace(): Promise<Workspace> {
    config({ 'daemon.commands_enabled': true, 'daemon.gateway_internal_url': 'http://127.0.0.1:8090', 'daemon.gateway_secret': 'test-gateway-secret' });
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202) });

    return WorkspaceFactory.new().onPlan(Plan.Business).create();
}

async function urMachine(workspace: Workspace, name = 'db-1', attributes: Bag = {}): Promise<Machine> {
    const machine = await MachineFactory.new().for(workspace).create({ name });
    await machine
        .forceFill({
            uid: crypto.randomUUID(),
            last_seen_at: now(),
            connected_at: now().subDay(),
            daemon_version: 'v0.1.1-pre.26',
            ...attributes,
        })
        .save();

    return machine;
}

/**
 * A check's packages as a daemon sends them. services: null leaves the field
 * out, as a daemon from before it does.
 */
async function urCheck(machine: Machine, packages: Record<string, [string, string, boolean?, Bag[]?]>): Promise<void> {
    const job = await DaemonJob.query().create({
        id: crypto.randomUUID(),
        machine_id: machine.id,
        kind: 'package_updates',
        state: 'succeeded',
        log: [],
        command: { job: { type: 'package_updates', apply: false, security_only: false } },
        result: {
            manager: 'apt',
            upgradable: [],
            security: [],
            reboot_required: false,
            applied: false,
            held: [],
            packages: Object.entries(packages).map(([name, p]) => ({
                name,
                installed: p[0],
                candidate: p[1],
                security: p[2] ?? false,
                arch: 'amd64',
                ...(p[3] !== undefined ? { services: p[3] } : {}),
            })),
        },
        finished_at: now(),
    });
    await PackageUpdates.ingest(job);
}

/** A machine with a PostgreSQL update waiting, and nginx and curl, as a new daemon reports them. */
async function urPostgresMachine(workspace: Workspace, attributes: Bag = {}): Promise<Machine> {
    const machine = await urMachine(workspace, 'db-1', attributes);
    await urCheck(machine, {
        'postgresql-16': ['16.4-1', '16.6-1', true, [{ unit: 'postgresql@16-main.service', running: true, via: 'program' }]],
        'postgresql-common': [
            '262',
            '263',
            false,
            [
                { unit: 'postgresql.service', running: true, via: 'unit' },
                { unit: 'postgresql@16-main.service', running: true, via: 'unit' },
            ],
        ],
        nginx: ['1.24.0-2', '1.24.0-3', false, [{ unit: 'nginx.service', running: true, via: 'unit' }]],
        curl: ['8.5.0-2', '8.5.0-3', false, []],
    });

    return machine;
}

function urSent(): Bag[] {
    return Http.recorded()
        .map(([request]) => request)
        .filter((r) => r.url().endsWith('/commands'))
        .map((r) => (r.data().command as { job: Bag }).job);
}

async function urFinish(machine: Machine, jobId: string, result: Bag): Promise<void> {
    (
        await withHeaders({ 'X-Gateway-Secret': 'test-gateway-secret' }).postJson(`/api/gateway/machines/${machine.uid}/ingest`, {
            envelopes: [{ v: 1, kind: 'job_update', payload: { job_id: jobId, state: 'succeeded', result } }],
        })
    ).assertOk();
}

const owner = async (workspace: Workspace): Promise<User> => (await workspace.owner())!;
const sorted = (list: unknown[]): unknown[] => [...list].map(String).sort();

test('a machine with a PostgreSQL update waiting says postgresql.service will restart before anything is installed', async () => {
    const workspace = await urWorkspace();
    const machine = await urPostgresMachine(workspace);

    expect((await MachinePackageUpdate.query().where('name', 'postgresql-common').first())!.services).toEqual([
        { unit: 'postgresql.service', running: true, via: 'unit' },
        { unit: 'postgresql@16-main.service', running: true, via: 'unit' },
    ]);

    const snapshot = (await actingAs(await owner(workspace)).getJson(`${workspace.url()}/machines/${machine.id}/updates`)).assertOk();
    snapshot.assertJsonPath('restartsKnown', true).assertJsonPath('heldBack', []).assertJsonPath('scheduled', []);
    const restarts = new Map((snapshot.json('mayRestart') as Bag[]).map((r) => [String(r.unit), r]));
    expect(sorted([...restarts.keys()])).toEqual(sorted(['postgresql.service', 'postgresql@16-main.service', 'nginx.service']));
    expect(restarts.get('postgresql.service')).toMatchObject({ certain: true, kind: 'database', packages: ['postgresql-common'] });
    expect(sorted(restarts.get('postgresql@16-main.service')!.packages as string[])).toEqual(sorted(['postgresql-16', 'postgresql-common']));
    expect(restarts.get('nginx.service')!.kind).toBeNull();
    expect((snapshot.json('packages') as Bag[]).find((p) => p.name === 'curl')!.services).toEqual([]);

    // The machine page has the same, so the Updates tab can say it without asking.
    (await get(`${workspace.url()}/machines/${machine.id}/system-updates`))
        .assertOk()
        .assertInertia((page) => page.where('overview.updates.restartsKnown', true).where('overview.updates.mayRestart.0.unit', 'postgresql.service').etc());
});

test('install_updates tells an agent what may restart, and needs confirm_protected for a protected service', async () => {
    const workspace = await urWorkspace();
    await urPostgresMachine(workspace, { protected_services: ['postgresql.service'] });
    const key = await mcpKey(workspace);

    const refused = await mcpCall(workspace, key, 'install_updates', { machine: 'db-1', confirm: 'db-1' });
    expect(refused.error).toBe(true);
    expect(refused.text).toContain('postgresql@16-main.service');
    expect(refused.text).toContain('confirm_protected');
    expect(urSent()).toEqual([]);

    const result = await mcpCall(workspace, key, 'install_updates', { machine: 'db-1', confirm: 'db-1', packages: ['nginx'] });
    const data = result.data as { restartsKnown: boolean; mayRestart: Bag[] };
    expect(result.error).toBe(false);
    expect(data.restartsKnown).toBe(true);
    expect(data.mayRestart.map((r) => r.unit)).toEqual(['nginx.service']);
    await DaemonJob.query().update({ state: 'succeeded' });

    const all = await mcpCall(workspace, key, 'install_updates', { machine: 'db-1', confirm: 'db-1', confirm_protected: true });
    expect(all.error).toBe(false);
    expect((all.data as { mayRestart: Bag[] }).mayRestart.map((r) => r.unit)).toContain('postgresql.service');

    const waiting = ((await mcpCall(workspace, key, 'get_updates_result', { machine: 'db-1' })).data as { waiting: { protected: string[]; heldBack: Bag[] } }).waiting;
    expect(waiting.protected).toEqual(['postgresql.service']);
    expect(waiting.heldBack.map((h) => h.name)).toEqual(['postgresql-16', 'postgresql-common']);
});

test('an older daemon sends no restart list, and the panel says nothing about restarts as before', async () => {
    const workspace = await urWorkspace();
    const machine = await urMachine(workspace, 'old-1', { daemon_version: 'v0.1.1-pre.26' });
    await urCheck(machine, { 'postgresql-16': ['16.4-1', '16.6-1', true], curl: ['8.5.0-2', '8.5.0-3'] });

    expect((await MachinePackageUpdate.query().where('machine_id', machine.id).get()).map((p) => p.services ?? null)).toEqual([null, null]);

    await machine.forceFill({ protected_services: ['postgresql.service', 'postgresql@16-main.service'] }).save();
    (await actingAs(await owner(workspace)).getJson(`${workspace.url()}/machines/${machine.id}/updates`))
        .assertOk()
        .assertJsonPath('restartsKnown', false)
        .assertJsonPath('mayRestart', [])
        .assertJsonPath('heldBack', [])
        .assertJsonPath('packages.0.services', null);

    // Nothing to hold back: installing works as it did, with no confirm.
    (await postJson(`${workspace.url()}/machines/${machine.id}/updates`, { security_only: false })).assertAccepted();
    expect(urSent()[0]).toEqual({ type: 'package_updates', apply: true, security_only: false });
});

test('updates can be set for a later time on one machine, wait, and can be cancelled', async () => {
    const workspace = await urWorkspace();
    const machine = await urPostgresMachine(workspace);
    const at = now().addDays(1).startOfHour();
    const url = `${workspace.url()}/machines/${machine.id}/updates`;

    (await actingAs(await owner(workspace)).postJson(url, { security_only: false, at: now().subHours(1).toIso8601String() }))
        .assertUnprocessable()
        .assertJsonValidationErrors({ at: 'future' });

    const created = (await postJson(url, { security_only: false, packages: ['nginx', 'curl'], at: at.toIso8601String() })).assertCreated();
    created.assertJsonPath('rollout.state', 'pending').assertJsonPath('rollout.total', 1).assertJsonPath('mayRestart', ['nginx.service']);
    expect(urSent()).toEqual([]);

    const rollout = await PackageRollout.query().sole();
    expect(rollout.scheduled_for!.equalTo(at)).toBe(true);
    expect((rollout.packages as { name: string }[]).map((p) => p.name)).toEqual(['nginx', 'curl']);
    expect((await rollout.targets().sole()).machine_id).toBe(machine.id);

    (await getJson(url))
        .assertOk()
        .assertJsonPath('scheduled.0.id', rollout.id)
        .assertJsonPath('scheduled.0.machines', 1)
        .assertJsonPath('scheduled.0.scheduledFor', at.toIso8601String());

    // Before it starts, the rollout says what it may restart there.
    (await getJson(`${workspace.url()}/updates/rollouts/${rollout.id}`)).assertOk().assertJsonPath('rollout.machines.0.mayRestart', ['nginx.service']);

    await PackageRollouts.make().tick();
    expect(urSent()).toEqual([]);

    (await deleteJson(`${workspace.url()}/updates/rollouts/${rollout.id}`)).assertOk();
    expect((await rollout.fresh())!.state).toBe('cancelled');
    (await getJson(url)).assertJsonPath('scheduled', []);

    travelTo(at.addMinutes(1));
    await PackageRollouts.make().tick();
    expect(urSent()).toEqual([]);

    // Security only, for later: the security updates by name.
    (await postJson(url, { security_only: true, at: now().addHours(1).toIso8601String() })).assertCreated();
    expect((await PackageRollout.query().latest('id').first())!.packages).toEqual([{ name: 'postgresql-16', version: null }]);

    // Viewers can't.
    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: 'viewer' });
    (await actingAs(viewer).postJson(url, { security_only: false, at: now().addHours(1).toIso8601String() })).assertForbidden();
});

test('a machine that protects postgresql.service installs its other updates on a scheduled run and leaves PostgreSQL waiting, with the reason', async () => {
    const workspace = await urWorkspace();
    const machine = await urPostgresMachine(workspace, { protected_services: ['postgresql.service'] });
    const url = `${workspace.url()}/machines/${machine.id}/updates`;
    const at = now().addHours(3);

    const snapshot = (await actingAs(await owner(workspace)).getJson(url)).assertOk();
    snapshot.assertJsonPath('protected', ['postgresql.service']);
    expect(snapshot.json('heldBack')).toEqual([
        { name: 'postgresql-16', security: true, units: ['postgresql@16-main.service'] },
        { name: 'postgresql-common', security: false, units: ['postgresql.service', 'postgresql@16-main.service'] },
    ]);

    (await postJson(url, { security_only: false, at: at.toIso8601String() }))
        .assertCreated()
        .assertJsonPath('heldBack.0.name', 'postgresql-16')
        .assertJsonPath('mayRestart', ['nginx.service']);

    travelTo(at.addMinutes(1));
    await machine.forceFill({ last_seen_at: now() }).save();
    await PackageRollouts.make().tick();

    // Every update but PostgreSQL's, by name.
    const sent = urSent();
    expect(sent).toHaveLength(1);
    expect(sent[0].type).toBe('package_install');
    expect(sorted(sent[0].packages as string[])).toEqual(sorted(['nginx', 'curl']));

    const target = await PackageRolloutMachine.query().sole();
    expect(target.held_back!.map((h) => h.name)).toEqual(['postgresql-16', 'postgresql-common']);
    expect(target.restarts).toEqual(['nginx.service']);

    await urFinish(machine, target.job_id!, { manager: 'apt', applied: true, reboot_required: false, upgradable: [], security: [] });
    await PackageRollouts.make().tick();

    await target.refresh();
    expect(target.state).toBe('done');
    expect(target.outcome).toBe(
        'Installed. Held back: postgresql-16, because it may restart postgresql@16-main.service; postgresql-common, because it may restart postgresql.service and postgresql@16-main.service.',
    );

    // The security fix still waits, still counts, and is still shown as held back.
    await machine.refresh();
    expect((await MachinePackageUpdate.query().where('machine_id', machine.id).orderBy('name').pluck<string>('name')).map(String)).toEqual(['postgresql-16', 'postgresql-common']);
    expect(machine.updates_count).toBe(2);
    expect(machine.security_updates_count).toBe(1);
    (await getJson(url)).assertJsonPath('heldBack.0.name', 'postgresql-16').assertJsonPath('heldBack.0.security', true);

    // The finish names what it may have restarted and what it held back.
    const done = await Activity.query().where('action', 'updates.rollout_done').sole();
    expect(done.meta).toMatchObject({ restarted: ['nginx.service'], held: ['postgresql-16', 'postgresql-common'] });
});

test('a scheduled run where every update is held back installs nothing and says why', async () => {
    const workspace = await urWorkspace();
    const machine = await urMachine(workspace, 'db-1', { protected_services: ['postgresql.service'] });
    await urCheck(machine, { 'postgresql-16': ['16.4-1', '16.6-1', true, [{ unit: 'postgresql@16-main.service', running: true, via: 'program' }]] });

    (await actingAs(await owner(workspace)).postJson(`${workspace.url()}/machines/${machine.id}/updates`, { security_only: false, at: now().addHours(1).toIso8601String() })).assertCreated();
    travel(2).hours();
    await machine.forceFill({ last_seen_at: now() }).save();
    await PackageRollouts.make().tick();

    expect(urSent()).toEqual([]);
    const target = await PackageRolloutMachine.query().sole();
    expect({ state: target.state, outcome: target.outcome }).toEqual({
        state: 'skipped',
        outcome: 'Held back: postgresql-16, because it may restart postgresql@16-main.service.',
    });
    expect(await MachinePackageUpdate.query().where('machine_id', machine.id).count()).toBe(1);
});

test('rollouts across machines leave out what each machine protects, from its policy too', async () => {
    const workspace = await urWorkspace();
    await urPostgresMachine(workspace);
    const web = await urMachine(workspace, 'web-1');
    await urCheck(web, { nginx: ['1.24.0-2', '1.24.0-3', false, [{ unit: 'nginx.service', running: true, via: 'unit' }]] });

    const policy = await MachinePolicies.defaultFor(workspace);
    (
        await actingAs(await owner(workspace)).put(`${workspace.url()}/settings/machine-policies/${policy.id}`, {
            ...policy.settings(),
            name: policy.name,
            protected_services: ['postgresql', 'docker.service'],
        })
    ).assertSessionHasNoErrors();
    expect((await policy.fresh())!.protected_services).toEqual(['docker.service', 'postgresql.service']);

    const rollout = await PackageRollouts.make().create(workspace, await owner(workspace), { all: true, mode: 'latest' });

    const sent = urSent();
    expect(sent).toHaveLength(2);
    expect(sorted(sent.find((j) => j.type === 'package_install')!.packages as string[])).toEqual(sorted(['nginx', 'curl']));
    expect(sent.find((j) => j.type === 'package_updates')).toEqual({ type: 'package_updates', apply: true, security_only: false });
    const detail = (await PackageRollouts.detail(rollout)) as { machines: { heldBack: { name: string }[] }[] };
    expect(detail.machines[0].heldBack[0].name).toBe('postgresql-16');
});

test('installing a protected service’s update by hand needs a confirm that names it', async () => {
    const workspace = await urWorkspace();
    const machine = await urPostgresMachine(workspace, { protected_services: ['postgresql.service'] });
    const url = `${workspace.url()}/machines/${machine.id}/updates`;

    (await actingAs(await owner(workspace)).postJson(url, { security_only: false, packages: ['postgresql-16'] }))
        .assertStatus(409)
        .assertJsonPath('error', 'This may restart postgresql@16-main.service, which this machine protects. Confirm to install it anyway.')
        .assertJsonPath('heldBack.0.name', 'postgresql-16');
    expect(urSent()).toEqual([]);

    // What doesn't touch a protected service needs nothing more.
    (await postJson(url, { security_only: false, packages: ['nginx'] })).assertAccepted();
    await DaemonJob.query().update({ state: 'succeeded' });

    (await postJson(url, { security_only: false, packages: ['postgresql-16'], confirm_protected: true })).assertAccepted();
    expect(urSent()[1]).toEqual({ type: 'package_install', packages: ['postgresql-16'] });
    expect((await Activity.query().where('action', 'machine.update').latest('id').first())!.meta).toMatchObject({ protected: ['postgresql@16-main.service'] });
});

test('the services a machine protects are set on the machine, cleaned, and only by those who manage machines', async () => {
    const workspace = await urWorkspace();
    const machine = await urPostgresMachine(workspace);
    const url = `${workspace.url()}/machines/${machine.id}/updates/protected`;

    (await actingAs(await owner(workspace)).putJson(url, { services: ['-x.service'] })).assertUnprocessable();
    (await putJson(url, { services: ['postgresql', 'docker.service', 'postgresql.service'] }))
        .assertOk()
        .assertJsonPath('protected', ['docker.service', 'postgresql.service'])
        .assertJsonPath('heldBack.0.name', 'postgresql-16');
    expect((await machine.fresh())!.protected_services).toEqual(['docker.service', 'postgresql.service']);
    expect(await Activity.query().where('action', 'machine.protect_services').exists()).toBe(true);

    (await putJson(url, { services: [] })).assertOk().assertJsonPath('protected', []);
    expect((await machine.fresh())!.protected_services ?? null).toBeNull();

    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: 'viewer' });
    (await actingAs(viewer).putJson(url, { services: ['nginx.service'] })).assertForbidden();
});
