/** tests/Feature/HiddenServicesTest.php */
import crypto from 'node:crypto';
import { expect, test } from 'vitest';
import { Plan } from '@/server/enums/Plan';
import { now } from '@/server/laravel/clock';
import { Activity } from '@/server/models/Activity';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { AppReleases } from '@/server/support/Deploys/AppReleases';
import { ServiceLabels } from '@/server/support/Deploys/ServiceLabels';
import { WorkspaceHealth } from '@/server/support/Health/WorkspaceHealth';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, getJson } from '@tests/harness';
import { logout } from '@tests/Support/Socialite';

type Bag = Record<string, unknown>;

const ownerOf = async (workspace: Workspace): Promise<User> => (await workspace.related<User>('owner'))!;
const services = (machine: Machine): Bag[] => (machine.inventory as { services: Bag[] }).services;

async function hiddenMachine(): Promise<[Workspace, Machine, string]> {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1', environment: 'production' });
    const service = (key: string, name: string, status: string) => ({ key, name, kind: 'container', manager: 'docker', status, ports: [], confidence: 90, details: [] });
    await machine.forceFill({
        uid: crypto.randomUUID(),
        last_seen_at: now(),
        services_count: 4,
        inventory: { scanned_at: now().getTimestamp(), complete: true, listeners: [], services: [
            service('docker:aaa111aaa111', 'shop', 'running'),
            service('docker:bbb222bbb222', '8232c33a-0769-42d9', 'exited'),
            service('docker:ccc333ccc333', 'f05ce976-1d2e-4f5a', 'exited'),
            service('systemd:multipathd.service', 'multipathd', 'running'),
        ] },
        alert_state: { services: { down: {
            'docker:bbb222bbb222': now().subHours(1).getTimestamp(),
            'docker:ccc333ccc333': now().subHours(1).getTimestamp(),
        } } },
    }).save();

    return [workspace, machine, `${workspace.url()}/machines/${machine.id}`];
}

const latestActivity = async () => {
    const activity = (await Activity.query().latest('id').first())!;
    return { action: activity.action, subject: activity.subject };
};

test('services are hidden and shown again in bulk, without touching the machine', async () => {
    const [workspace, machine, url] = await hiddenMachine();
    const owner = await ownerOf(workspace);

    (await actingAs(owner).put(`${url}/hidden-services`, { services: ['docker:bbb222bbb222', 'docker:ccc333ccc333', 'systemd:multipathd.service'], hidden: true }))
        .assertRedirect();

    await machine.refresh();
    expect(machine.hidden_services).toEqual(['container:8232c33a-0769-42d9', 'container:f05ce976-1d2e-4f5a', 'systemd:multipathd.service']);
    expect(machine.services_count).toBe(1);
    expect(await latestActivity()).toEqual({ action: 'service.hide', subject: '3 services' });

    (await actingAs(owner).get(url)).assertInertia((page) => page
        .where('machine.inventory.services.0.hidden', false)
        .where('machine.inventory.services.1.hidden', true)
        .etc());

    (await actingAs(owner).put(`${url}/hidden-services`, { services: ['systemd:multipathd.service'], hidden: false })).assertRedirect();
    expect((await machine.fresh())!.services_count).toBe(2);
    expect(await latestActivity()).toEqual({ action: 'service.unhide', subject: 'multipathd' });
});

test('a hidden container stays hidden when it is recreated with a new id, and the next scan keeps the count', async () => {
    const [, machine] = await hiddenMachine();
    await ServiceLabels.setHidden(machine, [services(machine)[1]], true);

    const inventory = structuredClone(machine.inventory) as { services: Bag[] };
    inventory.services[1].key = 'docker:ddd444ddd444';

    expect((await AppReleases.visible(machine, inventory.services))[1].hidden).toBe(true);
    expect(ServiceLabels.shownCount(machine, inventory.services)).toBe(3);
});

test('hidden services are not problems, and are left off status pages', async () => {
    const [workspace, machine] = await hiddenMachine();
    const titles = async () => (await new WorkspaceHealth().issues(workspace, await workspace.machines().get())).map((issue) => issue.title);

    expect(await titles()).toContain('8232c33a-0769-42d9 stopped on web-1');

    await ServiceLabels.setHidden(machine, [services(machine)[1], services(machine)[2]], true);
    expect((await titles()).join(' ')).not.toContain('stopped on web-1');

    (await actingAs(await ownerOf(workspace)).put(`${workspace.url()}/machines/${machine.id}/status-page`, {
        enabled: true, public: true, slug: 'web-one', title: 'Acme status', description: null,
        include_new: true, show_uptime: false, notice: null, notice_kind: null, services: [],
    })).assertSessionHasNoErrors();
    await logout();

    (await getJson('/status/web-one/status.json')).assertOk().assertJsonCount(2, 'components');
});

test('viewers cannot hide services, and unknown services are not found', async () => {
    const [workspace, , url] = await hiddenMachine();
    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer.id, { role: 'viewer' });

    (await actingAs(viewer).put(`${url}/hidden-services`, { services: ['docker:aaa111aaa111'], hidden: true })).assertForbidden();
    (await actingAs(await ownerOf(workspace)).put(`${url}/hidden-services`, { services: ['docker:nope'], hidden: true })).assertNotFound();
});
