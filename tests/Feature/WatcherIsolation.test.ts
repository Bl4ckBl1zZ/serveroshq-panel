/** tests/Feature/WatcherIsolationTest.php */
import crypto from 'node:crypto';
import { beforeEach, expect, test } from 'vitest';
import { app } from '@/server/laravel/container';
import { now } from '@/server/laravel/clock';
import { reportUsing } from '@/server/log';
import { Activity } from '@/server/models/Activity';
import type { Machine } from '@/server/models/Machine';
import type { Workspace } from '@/server/models/Workspace';
import { Notification } from '@/server/notifications';
import { MachineWatcher } from '@/server/support/Health/MachineWatcher';
import { ServiceWatcher } from '@/server/support/Health/ServiceWatcher';
import { MachineFactory, WorkspaceFactory } from '@tests/factories';
import { config, travel, withHeaders, type TestResponse } from '@tests/harness';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

beforeEach(() => {
    config({ 'serveros.coming_soon': false, 'daemon.gateway_secret': 'wis-secret' });
    Notification.fake();
});

function wisIngest(machine: Machine, payload: Row): Promise<TestResponse> {
    return withHeaders({ 'X-Gateway-Secret': 'wis-secret' })
        .postJson('/api/gateway/machines/' + machine.uid + '/ingest', { envelopes: [{ v: 1, kind: 'inventory', payload }] });
}

/** One workspace's reporting machine, and another's that has gone quiet. */
async function wisMachines(): Promise<[Machine, Machine, Workspace]> {
    const first = await WorkspaceFactory.new().create();
    const reporting = await MachineFactory.new().for(first).create({ name: 'reporter', environment: 'production' });
    await reporting.forceFill({ uid: crypto.randomUUID(), last_seen_at: now() }).save();
    const second = await WorkspaceFactory.new().create();
    const victim = await MachineFactory.new().for(second).create({ name: 'web-1', environment: 'production' });
    await victim.forceFill({ uid: crypto.randomUUID(), last_seen_at: now() }).save();

    return [reporting, victim, second];
}

function wisService(status: string, mounts: unknown): Row {
    return {
        key: 'docker:aaa111aaa111', name: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', kind: 'app', manager: 'docker',
        status, ports: [], details: { image: 'nginx:latest', mounts },
    };
}

test('a report with a list where text belongs is stored in the shape the protocol says, and the watcher goes on to other workspaces', async () => {
    const [reporting, victim, second] = await wisMachines();
    const inventory = (service: Row) => ({ scanned_at: now().getTimestamp(), complete: true, listeners: [], services: [service] });

    (await wisIngest(reporting, inventory(wisService('running', '')))).assertOk();
    await MachineWatcher.make().run();
    await victim.forceFill({ last_seen_at: now().subHours(2) }).saveQuietly();

    travel(2).minutes();
    (await wisIngest(reporting, inventory(wisService('stopped', ['unexpected', 'list'])))).assertOk();

    // What isn't text isn't kept as a detail.
    expect(((await reporting.refresh()).inventory as Row).services[0].details).toEqual({ image: 'nginx:latest' });

    await MachineWatcher.make().run();

    expect(await Activity.query().where('workspace_id', second.id).where('action', 'machine.offline').exists()).toBe(true);
});

test('every field of a stored inventory has the type its readers expect, whatever was sent', async () => {
    const [reporting] = await wisMachines();

    (await wisIngest(reporting, {
        scanned_at: now().getTimestamp(), complete: 'yes', duration_ms: ['x'],
        services: [
            'not a service',
            { name: 'no key' },
            { key: ['docker:x'], name: 'list for a key' },
            {
                key: 'docker:ok', name: 'web', kind: ['app'], manager: 'docker', status: ['running'], version: 7,
                ports: [80, '443', ['x'], 'http'], config_paths: ['/etc/a', ['b']], capabilities: 'all', confidence: 'high',
                details: { image: 'nginx', restarts: 3, managed: true, mounts: ['a'], labels: { a: ['b'] } },
                extra: { nested: ['deep'] },
            },
        ],
        listeners: [{ proto: 'tcp', address: ['0.0.0.0'], port: '80', pid: ['x'] }, 'junk'],
        certificates: [{ path: '/etc/ssl/a.pem', names: ['a.example.com', ['b']], not_after: 'soon' }],
        scheduled: 'none',
        warnings: ['one', ['two']],
    })).assertOk();

    const inventory = (await reporting.refresh()).inventory as Row;
    expect(inventory.complete).toBe(false);
    expect(inventory).not.toHaveProperty('duration_ms');
    expect(inventory.services).toHaveLength(1);
    // toMatchArray: each key given is equal; others may be there too.
    const expected: Row = {
        key: 'docker:ok', name: 'web', kind: null, manager: 'docker', status: null, version: null,
        ports: [80, 443], config_paths: ['/etc/a'], capabilities: [], confidence: 0,
        details: { image: 'nginx', restarts: '3', managed: 'true' },
        extra: [],
    };
    for (const [key, value] of Object.entries(expected)) {
        expect(inventory.services[0][key], key).toEqual(value);
    }
    expect(inventory.listeners).toEqual([{ proto: 'tcp', address: null, port: 80, pid: null }]);
    expect(inventory.certificates).toEqual([{ path: '/etc/ssl/a.pem', names: ['a.example.com'], not_after: null }]);
    expect(inventory.scheduled).toEqual([]);
    expect(inventory.warnings).toEqual(['one']);

    // Not an inventory at all is still turned down.
    (await wisIngest(reporting, { services: 'none', listeners: [] })).assertStatus(422);
});

test('a machine whose check fails is reported and skipped, and the machines after it are still checked', async () => {
    const [reporting, victim, second] = await wisMachines();
    // A report stored before reports were checked on the way in, or anything else that goes wrong for one machine.
    await reporting.forceFill({ inventory: { scanned_at: now().getTimestamp(), complete: true, listeners: [], services: [wisService('running', '')] } }).saveQuietly();
    await victim.forceFill({ last_seen_at: now().subHours(2) }).saveQuietly();

    const failing = new (class extends ServiceWatcher {
        override async check(): Promise<number> {
            throw new Error('Array to string conversion');
        }
    })();
    app.instance(MachineWatcher.phpClass, new MachineWatcher(undefined, failing));
    const reported: string[] = [];
    const unhook = reportUsing((e) => void reported.push(e instanceof Error ? e.message : String(e)));

    try {
        const sent = await MachineWatcher.make().run();

        expect(sent).toBe(1);
        expect(reported).toEqual(['Array to string conversion']);
        expect(await Activity.query().where('workspace_id', second.id).where('action', 'machine.offline').exists()).toBe(true);
    } finally {
        unhook();
    }
});
