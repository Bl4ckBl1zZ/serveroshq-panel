/** tests/Feature/AppReleasesTest.php */
import crypto from 'node:crypto';
import { expect, test } from 'vitest';
import { Plan } from '@/server/enums/Plan';
import { Http, type Request as ClientRequest } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { Activity } from '@/server/models/Activity';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Notification } from '@/server/notifications';
import { AppReleases } from '@/server/support/Deploys/AppReleases';
import { MachineWatcher } from '@/server/support/Health/MachineWatcher';
import { withQueryLog } from '@tests/Support/logs/queryLog';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, Storage, travel, UploadedFile } from '@tests/harness';

async function shopInventory(machine: Machine, oldStatus: string, newStatus = 'running'): Promise<void> {
    const svc = (key: string, name: string, status: string) => ({ key, name, kind: 'app', manager: 'docker', status, ports: [], confidence: 90, details: { managed: 'true' } });
    await machine
        .forceFill({
            inventory: {
                scanned_at: now().getTimestamp(),
                complete: true,
                listeners: [],
                services: [svc('docker:111111111111', '/serveros-shop-' + 'a'.repeat(12), oldStatus), svc('docker:222222222222', '/serveros-shop-' + 'b'.repeat(12), newStatus), svc('docker:333333333333', 'postgres', 'running')],
            },
            service_stats: [],
            last_seen_at: now(),
        })
        .save();
}

async function shopMachine(oldStatus = 'running'): Promise<[Workspace, Machine, string]> {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1', environment: 'production' });
    await machine.forceFill({ uid: crypto.randomUUID(), last_seen_at: now() }).save();

    for (const [i, commit] of ['a'.repeat(40), 'b'.repeat(40)].entries()) {
        const job = await DaemonJob.query().create({
            id: crypto.randomUUID(),
            machine_id: machine.id,
            kind: 'deploy',
            service: 'shop',
            state: 'succeeded',
            log: [],
            command: { job: { type: 'deploy', service: 'shop', repo: 'https://github.com/acme/shop', commit } },
        });
        await job.forceFill({ created_at: now().subMinutes(10 - i) }).save();
    }

    await shopInventory(machine, oldStatus);

    return [workspace, machine, workspace.url()];
}

const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;

test('a deployed app has one page that stays put across versions', async () => {
    const [workspace, machine, base] = await shopMachine();
    const owner = await ownerOf(workspace);

    (await actingAs(owner).get(`${base}/machines/${machine.id}/services/app:shop`)).assertOk().assertInertia((page) => page.where('service.key', 'docker:222222222222').where('service.app', 'shop'));

    (await actingAs(owner).get(`${base}/machines/${machine.id}/services/docker:111111111111`)).assertRedirect(`${base}/machines/${machine.id}/services/app:shop`);

    (await actingAs(owner).get(`${base}/machines/${machine.id}`)).assertInertia((page) =>
        page.has('machine.inventory.services', 2).where('machine.inventory.services.0.app', 'shop').where('machine.inventory.services.1.name', 'postgres'),
    );

    config({ 'daemon.commands_enabled': true, 'daemon.gateway_internal_url': 'http://127.0.0.1:8090', 'daemon.gateway_secret': 'test-gateway-secret' });
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202) });
    (await actingAs(owner).postJson(`${base}/machines/${machine.id}/services/app:shop/actions`, { action: 'restart' })).assertAccepted();
    Http.assertSent((r: ClientRequest) => r.url().endsWith('/commands') && r.data().command.job.service === 'docker:222222222222');
});

test('the version a deploy stops is not an outage', async () => {
    Notification.fake();
    const [, machine] = await shopMachine();
    const watch = () => MachineWatcher.make().run();

    expect(await watch()).toBe(0);

    await shopInventory(machine, 'stopped');
    expect(await watch()).toBe(0);
    expect(await Activity.query().where('action', 'service.down').exists()).toBe(false);

    await shopInventory(machine, 'stopped', 'stopped');
    expect(await watch()).toBe(1);
});

test('needs attention items can be marked as read until they happen again', async () => {
    Notification.fake();
    const [workspace, machine, base] = await shopMachine();
    const owner = await ownerOf(workspace);
    const watch = () => MachineWatcher.make().run();
    await watch();
    await shopInventory(machine, 'stopped', 'stopped');
    await watch();

    const issues = async (user: User) => {
        const response = await actingAs(user).get(`${base}/`);
        let found: { id: string; title: string }[] = [];
        response.assertInertia((page) => page.where('issues', (value: { id: string; title: string }[]) => ((found = value), true)));

        return found;
    };
    const down = (await issues(owner)).find((i) => i.title.includes('stopped on web-1'));
    expect(down).not.toBeUndefined();

    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer.id, { role: 'viewer' });
    (await actingAs(viewer).post(`${base}/issues/dismiss`, { ids: [down!.id] })).assertForbidden();

    (await actingAs(owner).post(`${base}/issues/dismiss`, { ids: [down!.id] })).assertRedirect();
    expect((await issues(owner)).map((i) => i.id)).not.toContain(down!.id);
    expect((await issues(viewer)).map((i) => i.id)).not.toContain(down!.id);

    await shopInventory(machine, 'stopped');
    await watch();
    travel(2).minutes();
    await shopInventory(machine, 'stopped', 'stopped');
    await watch();
    expect((await issues(owner)).map((i) => i.id)).toContain(down!.id);
});

test('services can be given names of their own, which outlive a redeploy', async () => {
    const [workspace, machine, base] = await shopMachine();
    const owner = await ownerOf(workspace);

    (await actingAs(owner).put(`${base}/machines/${machine.id}/services/app:shop/label`, { label: 'Online shop' })).assertRedirect();
    (await actingAs(owner).put(`${base}/machines/${machine.id}/services/docker:333333333333/label`, { label: 'Main database' })).assertRedirect();

    await shopInventory((await machine.fresh())!, 'stopped');
    (await actingAs(owner).get(`${base}/machines/${machine.id}`)).assertInertia((page) =>
        page.where('machine.inventory.services.0.label', 'Online shop').where('machine.inventory.services.1.label', 'Main database'),
    );
    expect(await Activity.query().where('action', 'service.rename').count()).toBe(2);

    (await actingAs(owner).put(`${base}/machines/${machine.id}/services/app:shop/label`, { label: '' })).assertRedirect();
    expect((await machine.fresh())!.service_labels).toEqual({ 'container:postgres': 'Main database' });

    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer.id, { role: 'viewer' });
    (await actingAs(viewer).put(`${base}/machines/${machine.id}/services/app:shop/label`, { label: 'x' })).assertForbidden();
});

test(
    'services and machines can have icons of their own',
    async () => {
        Storage.fake('public');
        const [workspace, machine, base] = await shopMachine();
        const owner = await ownerOf(workspace);

        (await actingAs(owner).call('POST', `${base}/machines/${machine.id}/services/app:shop/icon`, {}, {}, { icon: UploadedFile.fake().image('shop.png', 64, 64) })).assertRedirect();
        (await actingAs(owner).call('POST', `${base}/machines/${machine.id}/icon`, {}, {}, { icon: UploadedFile.fake().image('box.webp', 64, 64) })).assertRedirect();

        const path = ((await machine.fresh())!.service_icons as Record<string, string>)['app:shop'];
        Storage.disk('public').assertExists(path);
        const iconPath = (await machine.fresh())!.icon_path!;
        (await actingAs(owner).get(`${base}/machines/${machine.id}`)).assertInertia((page) =>
            page.where('machine.iconUrl', Storage.disk('public').url(iconPath)).where('machine.inventory.services.0.icon', Storage.disk('public').url(path)),
        );

        (await actingAs(owner).call('POST', `${base}/machines/${machine.id}/icon`, {}, {}, { icon: UploadedFile.fake().create('x.svg', 1, 'image/svg+xml') })).assertSessionHasErrors('icon');
        (await actingAs(owner).delete(`${base}/machines/${machine.id}/services/app:shop/icon`)).assertRedirect();
        Storage.disk('public').assertMissing(path);
        expect((await machine.fresh())!.service_icons).toBeNull();
    },
);

test('the list looks past invalid recent jobs to the same live release as the detail page', async () => {
    const [workspace, machine, base] = await shopMachine();
    const owner = await ownerOf(workspace);
    const at = now();
    for (let i = 9; i >= 0; i--) {
        await DaemonJob.query().create({
            id: '00000000-0000-4000-8000-00000000000' + i,
            machine_id: machine.id, service: 'shop', kind: i > 1 && i % 2 ? 'deploy' : 'rollback',
            state: 'succeeded', log: [], created_at: at,
            result: i > 1 ? {} : { commit: (i ? 'a' : 'b').repeat(40) },
            command: { job: { type: 'deploy', service: 'shop' } },
        });
    }
    const other = await MachineFactory.new().for(workspace).create({ name: 'web-2' });
    await shopInventory(other, 'running');
    const page = await actingAs(owner).get(base + '/machines');
    page.assertOk().assertInertia((p) => p.has('machines.0.inventory.services', 2)
        .where('machines.0.inventory.services.0.name', '/serveros-shop-aaaaaaaaaaaa')
        .where('machines.0.inventory.services.0.app', 'shop')
        .has('machines.1.inventory.services', 3).missing('machines.1.inventory.services.0.app'));
    (await actingAs(owner).get(base + '/machines/' + machine.id)).assertOk().assertInertia((p) =>
        p.where('machine.inventory.services.0.name', '/serveros-shop-aaaaaaaaaaaa'));
});

test('the list only searches older jobs for releases reported by that machine', async () => {
    const [workspace, machine] = await shopMachine();
    const other = await MachineFactory.new().for(workspace).create();
    for (let i = 0; i < 101; i++) {
        await DaemonJob.query().create({
            id: crypto.randomUUID(), machine_id: other.id, service: 'shop', state: 'succeeded',
            kind: 'deploy', command: { job: { type: 'deploy', service: 'shop' } },
        });
    }
    const inventories = new Map([
        [machine.id, machine.inventory],
        [other.id, { services: [{ name: 'serveros-api-cccccccccccc' }] }],
    ]);
    const { result, queries } = await withQueryLog(() => AppReleases.forList(inventories));
    expect(result.get(machine.id)).toEqual({ shop: 'bbbbbbbbbbbb' });
    expect(result.get(other.id)).toEqual({});
    expect(queries).toHaveLength(1);

    // All the jobs match now, but none is an app. Walk back in progressively larger batches.
    inventories.set(other.id, machine.inventory);
    const fallback = await withQueryLog(() => AppReleases.forList(inventories));
    expect(fallback.result.get(other.id)).toEqual({});
    expect(fallback.queries.length).toBeLessThanOrEqual(3);
});

test('seven large inventories do not overflow the SQLite parameter limit', async () => {
    const inventories = new Map<number, Machine['inventory']>();
    for (let id = 1; id <= 7; id++) {
        inventories.set(id, {
            services: Array.from({ length: 5000 }, (_, i) => ({ name: `serveros-site-${id}-${i}-aaaaaaaaaaaa` })),
        });
    }
    const live = await AppReleases.forList(inventories);
    expect([...live.keys()]).toEqual([...inventories.keys()]);
    for (const releases of live.values()) expect(releases).toEqual({});
});
