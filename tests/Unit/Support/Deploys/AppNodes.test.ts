/**
 * AppNodes::machineLeaving() as Machine's `deleting` hook runs it
 * (app/Support/Deploys/AppNodes.php), for the parts that are ported.
 */
import { expect, test } from 'vitest';
import { AppRemote } from '@/server/models/AppRemote';
import { Machine } from '@/server/models/Machine';
import { MachineFactory, WorkspaceFactory } from '@tests/factories';

test('a deleted machine is no longer picked by the apps of its workspace', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const leaving = await MachineFactory.new().for(workspace).create();
    const stays = await MachineFactory.new().for(workspace).create();
    const entry = await MachineFactory.new().for(workspace).create();
    await entry.forceFill({ app_settings: {
        shop: { scaling: { nodes: [leaving.id, stays.id], max: 3 } },
        blog: { scaling: { nodes: [leaving.id] } },
        docs: { scaling: { nodes: [stays.id] } },
    } }).save();

    await leaving.delete();

    const settings = (await Machine.query().find(entry.id))!.app_settings!;
    expect(settings.shop).toEqual({ scaling: { nodes: [stays.id], max: 3 } });
    expect(settings.blog).toStrictEqual({ scaling: [] });
    expect(settings.docs).toEqual({ scaling: { nodes: [stays.id] } });
});

test('a machine whose apps have copies elsewhere is deleted, and the copies are forgotten', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const entry = await MachineFactory.new().for(workspace).create();
    const node = await MachineFactory.new().for(workspace).create();
    await AppRemote.query().forceCreate({ machine_id: entry.id, node_machine_id: node.id, service: 'shop', state: 'serving' });

    expect(await entry.delete()).toBe(true);
    expect(await Machine.query().find(entry.id)).toBeNull();
    expect(await AppRemote.query().where('machine_id', entry.id).count()).toBe(0);
});

test('a machine running copies of another machine\'s app is deleted, and its copies go', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const entry = await MachineFactory.new().for(workspace).create();
    const node = await MachineFactory.new().for(workspace).create();
    await AppRemote.query().forceCreate({ machine_id: entry.id, node_machine_id: node.id, service: 'shop', state: 'serving' });

    expect(await node.delete()).toBe(true);
    expect(await Machine.query().find(node.id)).toBeNull();
    expect(await AppRemote.query().where('node_machine_id', node.id).count()).toBe(0);
    expect(await Machine.query().find(entry.id)).not.toBeNull();
});
