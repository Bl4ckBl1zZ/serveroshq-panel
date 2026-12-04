/** tests/Feature/MachineSettingsPageTest.php */
import crypto from 'node:crypto';
import { expect, test } from 'vitest';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, type AssertableInertia } from '@tests/harness';
import { now } from '@/server/laravel/clock';
import type { Machine } from '@/server/models/Machine';
import type { Tag } from '@/server/models/Tag';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { LogStore } from '@/server/support/Logs/LogStore';

const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;

async function settingsPageMachine(workspace: Workspace, attributes: Record<string, unknown> = {}): Promise<Machine> {
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1', provider: 'Hetzner' });
    await machine
        .forceFill({
            uid: crypto.randomUUID(),
            daemon_version: 'v0.2.0',
            last_seen_at: now(),
            facts: { os: 'Ubuntu', hosting: { provider: 'Hetzner', region: 'fsn1', instance_type: 'CX32' } },
            ...attributes,
        })
        .save();

    return (await machine.fresh())!;
}

function settingsPageUrl(workspace: Workspace, machine: Machine): string {
    return workspace.url() + '/machines/' + machine.id + '/settings';
}

async function settingsPageLogs(machine: Machine, service: string, lines: number): Promise<void> {
    const ms = now().getTimestampMs();
    await (await LogStore.counts(machine.workspace_id))
        .insertInto('log_counts')
        .values({ machine_id: machine.id, minute: ms - (ms % 60_000), service, level: 'info', n: lines })
        .execute();
}

test('the settings page passes what the daemon detected and the providers in use', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const machine = await settingsPageMachine(workspace, { updates_count: 4 });
    await MachineFactory.new().for(workspace).create({ provider: 'Vultr' });

    (await actingAs(await ownerOf(workspace)).get(settingsPageUrl(workspace, machine))).assertOk().assertInertia((page: AssertableInertia) =>
        page
            .component('workspace/MachineSettings')
            .where('detected.provider', 'Hetzner')
            .where('detected.region', 'fsn1')
            .where('detected.tier', 'CX32')
            .where('providers', ['Hetzner', 'Vultr'])
            .where('updatesWaiting', 4)
            .where('deployEnabled', false)
            .missing('skippedLogs'),
    );
});

test('a machine the daemon knows nothing about detects nothing', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const machine = await settingsPageMachine(workspace, { facts: null });

    (await actingAs(await ownerOf(workspace)).get(settingsPageUrl(workspace, machine))).assertOk().assertInertia((page: AssertableInertia) =>
        page.where('detected.provider', null).where('detected.region', null).where('detected.tier', null).where('updatesWaiting', 0),
    );
});

test('stored lines are counted for each skipped service once asked', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const machine = await settingsPageMachine(workspace, {
        log_skip: { services: ['shop-*', 'worker'], patterns: [{ service: null, pattern: 'GET /healthz' }] },
    });
    await settingsPageLogs(machine, 'shop-api', 10);
    await settingsPageLogs(machine, 'shop-web', 4);
    await settingsPageLogs(machine, 'postgres', 7);

    const url = settingsPageUrl(workspace, machine);
    const owner = await ownerOf(workspace);
    const version = (await actingAs(owner).get(url)).inertiaPage().version;

    (
        await actingAs(owner)
            .withHeaders({ 'X-Inertia': 'true', 'X-Inertia-Version': String(version ?? ''), 'X-Inertia-Partial-Component': 'workspace/MachineSettings', 'X-Inertia-Partial-Data': 'skippedLogs' })
            .get(url)
    )
        .assertOk()
        .assertJsonPath('props.skippedLogs', [
            { rule: 'shop-*', services: [{ service: 'shop-api', lines: 10 }, { service: 'shop-web', lines: 4 }] },
            { rule: 'worker', services: [] },
        ]);
});

test('saving the whole form with an empty region goes back to the detected one', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const machine = await settingsPageMachine(workspace, { region: 'nbg1', region_manual: true });

    (
        await actingAs(await ownerOf(workspace)).patch(workspace.url() + '/machines/' + machine.id, {
            name: 'web-1',
            environment: 'production',
            provider: '',
            region: '',
            tier: 'CX32',
            tags: ['customer:acme'],
        })
    )
        .assertRedirect()
        .assertSessionHasNoErrors();

    await machine.refresh();
    expect(machine.region).toBe('fsn1');
    expect(machine.region_manual).toBe(false);
    expect(machine.tier).toBe('CX32');
    expect((await machine.tags().get()).map((tag: Tag) => tag.name)).toStrictEqual(['customer:acme']);
});

test('people who can only view still get the page without the collected data', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const machine = await settingsPageMachine(workspace);
    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: 'viewer' });

    (await actingAs(viewer).get(settingsPageUrl(workspace, machine))).assertOk().assertInertia((page: AssertableInertia) => page.where('canManage', false).has('policy').has('logSkip'));
});

