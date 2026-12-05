/** The service group tools make groups inside groups, move them, and show the tree. */
import crypto from 'node:crypto';
import { beforeEach, expect, test } from 'vitest';
import { Plan } from '@/server/enums/Plan';
import { now } from '@/server/laravel/clock';
import { ServiceGroup } from '@/server/models/ServiceGroup';
import type { Workspace } from '@/server/models/Workspace';
import { MachineFactory, WorkspaceFactory } from '@tests/factories';
import { config, mcpCall, mcpKey } from '@tests/harness';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Bag = Record<string, any>;

beforeEach(() => {
    config({ 'mcp.groups': ['App\\Mcp\\Tools\\ServiceTools'] });
});

async function setUp(): Promise<[Workspace, string]> {
    config({ 'daemon.commands_enabled': true });
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1' });
    await machine.forceFill({
        uid: crypto.randomUUID(),
        last_seen_at: now(),
        inventory: { scanned_at: now().getTimestamp(), complete: true, listeners: [], services: [
            { key: 'docker:aaa', name: 'posthog-plugins', kind: 'app', manager: 'docker', status: 'running', ports: [], details: [] },
            { key: 'docker:bbb', name: 'convex-kafka', kind: 'app', manager: 'docker', status: 'running', ports: [], details: [] },
        ] },
    }).save();

    return [workspace, await mcpKey(workspace)];
}

test('create_service_group makes a group inside another, and list_service_groups shows the tree', async () => {
    const [workspace, key] = await setUp();
    expect((await mcpCall(workspace, key, 'create_service_group', { machine: 'web-1', name: 'Main server' })).error).toBe(false);
    const made = await mcpCall(workspace, key, 'create_service_group', { machine: 'web-1', name: 'posthog', services: ['posthog-plugins'], parent: 'Main server' });
    expect(made.error, made.text).toBe(false);

    const main = await ServiceGroup.query().where('name', 'Main server').sole();
    const posthog = await ServiceGroup.query().where('name', 'posthog').sole();
    expect((made.data as Bag).group).toMatchObject({ parent: { id: main.id, name: 'Main server' }, groups: [], services: [{ key: 'docker:aaa' }] });
    expect(main.services).toEqual([`group:${posthog.id}`]);

    const listed = await mcpCall(workspace, key, 'list_service_groups', { machine: 'web-1' });
    const byName = Object.fromEntries(((listed.data as Bag).groups as { name: string }[]).map((g) => [g.name, g]));
    expect(byName['Main server']).toMatchObject({ parent: null, groups: [{ id: posthog.id, name: 'posthog' }], services: [], missing: [] });
    expect(byName.posthog).toMatchObject({ parent: { id: main.id } });
});

test('update_service_group moves a group, to the top too, and refuses a loop', async () => {
    const [workspace, key] = await setUp();
    await mcpCall(workspace, key, 'create_service_group', { machine: 'web-1', name: 'One' });
    await mcpCall(workspace, key, 'create_service_group', { machine: 'web-1', name: 'Two', parent: 'One' });

    const loop = await mcpCall(workspace, key, 'update_service_group', { machine: 'web-1', group: 'One', parent: 'Two' });
    expect(loop.error).toBe(true);
    expect(loop.text).toContain('can’t go inside');

    const moved = await mcpCall(workspace, key, 'update_service_group', { machine: 'web-1', group: 'Two', parent: '' });
    expect(moved.error, moved.text).toBe(false);
    expect((moved.data as Bag).group.parent).toBeNull();
    expect((await ServiceGroup.query().where('name', 'One').sole()).services).toEqual([]);

    // Changing the services leaves the groups inside alone.
    await mcpCall(workspace, key, 'update_service_group', { machine: 'web-1', group: 'One', parent: 'Two' });
    await mcpCall(workspace, key, 'update_service_group', { machine: 'web-1', group: 'Two', services: ['convex-kafka'] });
    const two = await ServiceGroup.query().where('name', 'Two').sole();
    const one = await ServiceGroup.query().where('name', 'One').sole();
    expect(two.services).toEqual(['docker:bbb', `group:${one.id}`]);
});

test('delete_service_group moves what the group held up into its parent', async () => {
    const [workspace, key] = await setUp();
    await mcpCall(workspace, key, 'create_service_group', { machine: 'web-1', name: 'Outer' });
    await mcpCall(workspace, key, 'create_service_group', { machine: 'web-1', name: 'Middle', services: ['convex-kafka'], parent: 'Outer' });
    await mcpCall(workspace, key, 'create_service_group', { machine: 'web-1', name: 'Inner', parent: 'Middle' });

    const deleted = await mcpCall(workspace, key, 'delete_service_group', { machine: 'web-1', group: 'Middle', confirm: 'Middle' });
    expect(deleted.error, deleted.text).toBe(false);
    const inner = await ServiceGroup.query().where('name', 'Inner').sole();
    expect((await ServiceGroup.query().where('name', 'Outer').sole()).services).toEqual(['docker:bbb', `group:${inner.id}`]);
});
