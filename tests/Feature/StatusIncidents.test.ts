/** tests/Feature/StatusIncidentsTest.php */
import crypto from 'node:crypto';
import { expect, test } from 'vitest';
import { Auth } from '@/server/auth';
import { Plan } from '@/server/enums/Plan';
import { now } from '@/server/laravel/clock';
import { Activity } from '@/server/models/Activity';
import type { Machine } from '@/server/models/Machine';
import { StatusIncident } from '@/server/models/StatusIncident';
import { StatusPage } from '@/server/models/StatusPage';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { WorkspaceStatusPage } from '@/server/models/WorkspaceStatusPage';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, get, getJson, travel } from '@tests/harness';

async function incidentsSetup(): Promise<[Workspace, Machine, string]> {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Business).create();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'Web One' });
    await machine
        .forceFill({
            uid: crypto.randomUUID(),
            last_seen_at: now(),
            inventory: {
                scanned_at: now().getTimestamp(),
                complete: true,
                listeners: [],
                services: [{ key: 'docker:aaa', name: 'shop', kind: 'app', manager: 'docker', status: 'running', ports: [], confidence: 90 }],
            },
        })
        .save();
    const page = new StatusPage({ slug: 'web-one', enabled: true, public: true, show_uptime: true, include_new: true, services: [] });
    page.machine_id = machine.id;
    await page.save();
    const fleet = new WorkspaceStatusPage({ slug: 'acme', enabled: true, public: true, show_uptime: true });
    fleet.workspace_id = workspace.id;
    await fleet.save();

    return [workspace, machine, workspace.url()];
}

const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;
const lastAction = async () => ((await Activity.query().latest('id').first()) as Activity).action;

test('an incident is posted, updated and resolved, and visitors follow it', async () => {
    const [workspace, machine, base] = await incidentsSetup();
    const owner = await ownerOf(workspace);

    (
        await actingAs(owner).post(`${base}/status-incidents`, {
            title: 'Checkout is failing',
            impact: 'major',
            state: 'investigating',
            message: 'We’re looking into failed payments.',
            machine_id: machine.id,
        })
    ).assertSessionHasNoErrors();
    const incident = (await StatusIncident.query().sole()) as StatusIncident;
    expect(await lastAction()).toBe('status_page.incident_open');

    await Auth.logout();
    for (const url of ['/status/web-one', '/status/acme']) {
        (await get(url)).assertInertia((page) =>
            page
                .where('status.overall.label', 'Major outage')
                .has('status.notices', 1)
                .where('status.notices.0.title', 'Checkout is failing')
                .where('status.notices.0.resolvedAt', null)
                .where('status.notices.0.updates.0.message', 'We’re looking into failed payments.'),
        );
    }

    (await actingAs(owner).post(`${base}/status-incidents/${incident.id}/updates`, { state: 'identified', message: 'A bad deploy. Rolling it back.', impact: 'partial' })).assertSessionHasNoErrors();
    (await actingAs(owner).post(`${base}/status-incidents/${incident.id}/updates`, { state: 'resolved', message: 'Payments work again.' })).assertSessionHasNoErrors();

    const fresh = (await incident.fresh())!;
    expect(fresh.state).toBe('resolved');
    expect(fresh.impact).toBe('partial');
    expect(fresh.resolved_at).not.toBeNull();
    expect(await lastAction()).toBe('status_page.incident_resolve');

    await Auth.logout();
    (await get('/status/web-one')).assertInertia((page) =>
        page
            .where('status.overall.label', 'All systems operational')
            .where('status.notices.0.state', 'resolved')
            .has('status.notices.0.updates', 3)
            .where('status.notices.0.updates.0.message', 'Payments work again.'),
    );
    (await getJson('/status/web-one/status.json')).assertJsonPath('notices.0.title', 'Checkout is failing').assertJsonPath('notices.0.updates.2.state', 'investigating');

    travel(StatusIncident.KEEP_DAYS + 1).days();
    (await get('/status/web-one')).assertInertia((page) => page.has('status.notices', 0));
});

test('an incident about nothing in particular shows on the workspace page only', async () => {
    const [workspace, , base] = await incidentsSetup();

    (await actingAs(await ownerOf(workspace)).post(`${base}/status-incidents`, { title: 'Slow emails', impact: 'degraded', state: 'monitoring', message: 'Emails are arriving late.' })).assertSessionHasNoErrors();

    await Auth.logout();
    (await get('/status/acme')).assertInertia((page) => page.where('status.overall.label', 'Degraded performance').where('status.notices.0.title', 'Slow emails'));
    (await get('/status/web-one')).assertInertia((page) => page.where('status.overall.label', 'All systems operational').has('status.notices', 0));
});

test('the monitors page lists incidents, and only people who manage machines can post or delete them', async () => {
    const [workspace, , base] = await incidentsSetup();
    const owner = await ownerOf(workspace);
    const other = await MachineFactory.new().for(await WorkspaceFactory.new().create()).create();
    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer.id, { role: 'viewer' });
    const payload = { title: 'Down', impact: 'major', state: 'investigating', message: 'Looking.' };

    (await actingAs(viewer).post(`${base}/status-incidents`, payload)).assertForbidden();
    (await actingAs(owner).post(`${base}/status-incidents`, { ...payload, machine_id: other.id })).assertSessionHasErrors('machine_id');
    (await actingAs(owner).post(`${base}/status-incidents`, { ...payload, state: 'resolved' })).assertSessionHasErrors('state');
    (await actingAs(owner).post(`${base}/status-incidents`, payload)).assertSessionHasNoErrors();
    const incident = (await StatusIncident.query().sole()) as StatusIncident;

    (await actingAs(owner).get(`${base}/monitors`)).assertInertia((page) => page.component('workspace/Monitors').has('incidents', 1).where('incidents.0.title', 'Down').where('incidents.0.machineId', null));

    (await actingAs(viewer).delete(`${base}/status-incidents/${incident.id}`)).assertForbidden();
    const theirs = (await StatusIncident.query().create({ workspace_id: other.workspace_id, title: 'Theirs', impact: 'major', state: 'investigating', started_at: now() })) as StatusIncident;
    (await actingAs(owner).delete(`${base}/status-incidents/${theirs.id}`)).assertNotFound();

    (await actingAs(owner).delete(`${base}/status-incidents/${incident.id}`)).assertRedirect();
    expect(await StatusIncident.query().whereKey(incident.id).exists()).toBe(false);
    expect(await lastAction()).toBe('status_page.incident_delete');
});
