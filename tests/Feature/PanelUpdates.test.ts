/** tests/Feature/PanelUpdatesTest.php */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { artisan } from '@/server/console/kernel';
import { buildSchedule } from '@/server/console/schedule';
import { db } from '@/server/db';
import { ConnectionException, Factory, Http, type ClientRequest } from '@/server/httpClient';
import { Cache } from '@/server/laravel/cache';
import { now } from '@/server/laravel/clock';
import { app } from '@/server/laravel/container';
import { Activity } from '@/server/models/Activity';
import { DaemonRelease } from '@/server/models/DaemonRelease';
import type { Machine } from '@/server/models/Machine';
import { PanelUpdate } from '@/server/models/PanelUpdate';
import { User } from '@/server/models/User';
import { Workspace } from '@/server/models/Workspace';
import { ActivityLine } from '@/server/support/Activity/ActivityLine';
import { SelfHostedEntitlements } from '@/server/support/Entitlements/SelfHostedEntitlements';
import { MachinePolicies } from '@/server/support/Machines/MachinePolicies';
import { PanelUpdates } from '@/server/support/Updates/PanelUpdates';
import { MachineFactory, UserFactory, WorkspaceFactory, WorkspaceInvitationFactory } from '@tests/factories';
import { actingAs, type AssertableInertia, config, post, route, travel } from '@tests/harness';

const PANEL_RELEASES = 'https://api.github.com/repos/serveroshq/panel/releases/latest';

let versionFile: string;

beforeEach(() => {
    versionFile = path.join(os.tmpdir(), 'serveros-version' + randomBytes(5).toString('hex'));
    fs.writeFileSync(versionFile, '1.3.2\n');
    config({
        'serveros.updates.version_file': versionFile,
        'serveros.install.docker': true,
        'daemon.gateway_internal_url': 'http://127.0.0.1:8090',
        'daemon.gateway_secret': 'test-gateway-secret',
        'daemon.release_feed_url': 'https://serveros.com/api/daemon/releases/latest',
    });
    panelReleases('v1.4.0');
});

afterEach(() => {
    try {
        fs.unlinkSync(versionFile);
    } catch {
        // @unlink
    }
});

async function selfHostedPanel(): Promise<void> {
    config({ 'serveros.edition': 'self-hosted' });
    app.forgetInstance('entitlements');
    app.instance('entitlements', new SelfHostedEntitlements());
    await db().updateTable('install_identity').set({ set_up_at: now().toDateTimeString() } as never).where('id', '=', 1).execute();
}

function panelReleases(tag: string, reachable = true): void {
    Http.swap(new Factory());
    Http.fake({
        [PANEL_RELEASES]: reachable
            ? Http.response({ tag_name: tag, html_url: `https://github.com/serveroshq/panel/releases/tag/${tag}`, published_at: '2026-11-13T09:00:00Z', draft: false, prerelease: false })
            : () => {
                  throw new ConnectionException('unreachable');
              },
        '127.0.0.1:8090/*': Http.response({ ok: true }),
        'serveros.com/api/daemon/*': Http.response({ message: 'Not found' }, 404),
    });
}

function panelSettingsUrl(workspace: Workspace, p: string): string {
    return workspace.url() + '/settings/' + p;
}

async function updaterRuns(): Promise<void> {
    await artisan('panel:update-claim').assertSuccessful();
}

async function panelUpdateMachine(workspace: Workspace, name: string): Promise<Machine> {
    const machine = await MachineFactory.new().for(workspace).create({ name });
    await machine
        .forceFill({
            uid: crypto.randomUUID(),
            certificate_serial: randomBytes(6).toString('hex'),
            daemon_version: 'v0.1.1-pre.36',
            last_seen_at: now(),
            connected_at: now(),
            facts: { hostname: name, arch: 'x86_64' },
        })
        .save();

    return (await machine.fresh())!;
}

const owner = async (workspace: Workspace): Promise<User> => (await workspace.owner())!;

test('only a self-hosted install’s workspace owner sees updates or can start one', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const ownerUser = await owner(workspace);

    (await actingAs(ownerUser).get(panelSettingsUrl(workspace, 'general'))).assertInertia((page: AssertableInertia) => page.where('panelUpdate', null));
    (await actingAs(ownerUser).post(panelSettingsUrl(workspace, 'panel-update'))).assertNotFound();
    (await actingAs(ownerUser).getJson(panelSettingsUrl(workspace, 'panel-update'))).assertNotFound();

    await selfHostedPanel();
    const admin = await UserFactory.new().create();
    await workspace.members().attach(admin.id, { role: 'admin' });

    (await actingAs(admin).get(panelSettingsUrl(workspace, 'general'))).assertInertia((page: AssertableInertia) => page.where('panelUpdate', null));
    (await actingAs(admin).post(panelSettingsUrl(workspace, 'panel-update'))).assertNotFound();
    (await actingAs(admin).post(panelSettingsUrl(workspace, 'panel-update/check'))).assertNotFound();
    expect(await PanelUpdate.query().count()).toBe(0);
});

test('someone who signs up later owns a workspace but can’t update the install, unless made an admin', async () => {
    await selfHostedPanel();
    const workspace = await WorkspaceFactory.new().create();
    await WorkspaceInvitationFactory.new().for(workspace).create({ email: 'vic@example.com', role: 'viewer' });
    (
        await post(route('register.store'), { name: 'Vic', email: 'vic@example.com', password: 'Str0ng!pass-xyz-123', password_confirmation: 'Str0ng!pass-xyz-123' })
    ).assertSessionHasNoErrors();
    const vic = await User.query().where('email', 'vic@example.com').firstOrFail();
    await vic.forceFill({ email_verified_at: now() }).save();
    const own = await Workspace.query().where('owner_id', vic.id).firstOrFail();
    await updaterRuns();
    await PanelUpdates.check();

    (await actingAs(vic).get(panelSettingsUrl(own, 'general'))).assertInertia((page: AssertableInertia) =>
        page.where('panelUpdate', null).where('githubSetup.canSetUp', false),
    );
    (await actingAs(vic).post(panelSettingsUrl(own, 'panel-update'))).assertNotFound();
    expect(await PanelUpdate.query().count()).toBe(0);

    await vic.forceFill({ is_admin: true }).save();
    (await actingAs(vic).post(panelSettingsUrl(own, 'panel-update'))).assertSessionHasNoErrors();
    expect((await PanelUpdate.query().sole()).requested_by).toBe(vic.id);
});

test('checking finds a newer release on GitHub, and an unreachable GitHub keeps the last answer', async () => {
    await selfHostedPanel();
    const workspace = await WorkspaceFactory.new().create();
    const ownerUser = await owner(workspace);

    (await actingAs(ownerUser).get(panelSettingsUrl(workspace, 'general'))).assertInertia((page: AssertableInertia) =>
        page.where('panelUpdate.current', '1.3.2').where('panelUpdate.latest', null).where('panelUpdate.available', false).where('panelUpdate.checkedAt', null),
    );
    Http.assertNotSent((request: ClientRequest) => request.url() === PANEL_RELEASES);

    (await actingAs(ownerUser).post(panelSettingsUrl(workspace, 'panel-update/check'))).assertRedirect();
    (await actingAs(ownerUser).get(panelSettingsUrl(workspace, 'general'))).assertInertia((page: AssertableInertia) =>
        page
            .where('panelUpdate.latest', { version: '1.4.0', url: 'https://github.com/serveroshq/panel/releases/tag/v1.4.0', publishedAt: '2026-11-13T09:00:00Z' })
            .where('panelUpdate.available', true)
            .where('panelUpdate.reached', true),
    );

    panelReleases('v1.4.0', false);
    await artisan('panel:check-updates').assertFailed();
    expect(await PanelUpdates.lastCheck()).toMatchObject({ reached: false });
    expect((await PanelUpdates.available())?.version ?? null).toBe('1.4.0');

    panelReleases('v1.3.2');
    await artisan('panel:check-updates').assertSuccessful();
    expect(await PanelUpdates.available()).toBeNull();

    fs.writeFileSync(versionFile, 'dev\n');
    panelReleases('v9.0.0');
    await artisan('panel:check-updates').assertSuccessful();
    expect(await PanelUpdates.available()).toBeNull();
});

test('the release check runs every hour on self-hosted installs only', async () => {
    const scheduled = async () => (await buildSchedule()).events().some((event) => String(event.command).includes('panel:check-updates'));

    expect(await scheduled()).toBe(false);
});

test('an update can only start once the server runs the updater, and one at a time', async () => {
    await selfHostedPanel();
    const workspace = await WorkspaceFactory.new().create();
    const ownerUser = await owner(workspace);
    await PanelUpdates.check();

    (await actingAs(ownerUser).post(panelSettingsUrl(workspace, 'panel-update'))).assertSessionHasErrors('update');
    expect(await PanelUpdate.query().count()).toBe(0);

    await Cache.forever(PanelUpdates.UPDATER_SEEN, String(now().subMinutes(2).getTimestamp()));
    expect(await PanelUpdates.updaterSeen()).toBe(true);
    await Cache.forget(PanelUpdates.UPDATER_SEEN);

    await updaterRuns();
    config({ 'serveros.install.docker': false });
    (await actingAs(ownerUser).post(panelSettingsUrl(workspace, 'panel-update'))).assertSessionHasErrors('update');

    config({ 'serveros.install.docker': true });
    (await actingAs(ownerUser).post(panelSettingsUrl(workspace, 'panel-update'))).assertSessionHasNoErrors();
    (await actingAs(ownerUser).post(panelSettingsUrl(workspace, 'panel-update'))).assertSessionHasErrors('update');

    expect((await PanelUpdate.query().sole()).toArray()).toMatchObject({
        version: '1.4.0',
        from_version: '1.3.2',
        status: 'requested',
        workspace_id: workspace.id,
        requested_by: ownerUser.id,
    });
    expect(await ActivityLine.sentence(await Activity.query().where('action', 'panel.update').sole())).toContain('started updating ServerOS to 1.4.0');
});

test('the updater claims the update, and once the panel is back on it the workspace’s machines get the newest daemon', async () => {
    await selfHostedPanel();
    const workspace = await WorkspaceFactory.new().create();
    const ownerUser = await owner(workspace);
    await (await MachinePolicies.defaultFor(workspace)).update({ updates: 'approve' });
    const machine = await panelUpdateMachine(workspace, 'web-1');
    await panelUpdateMachine(await WorkspaceFactory.new().create(), 'elsewhere');
    await DaemonRelease.query().create({
        version: 'v0.1.1-pre.37',
        arch: 'amd64',
        channel: 'stable',
        sha256: 'a'.repeat(64),
        signature: Buffer.from('s'.repeat(64)).toString('base64'),
    });
    await PanelUpdates.check();
    await updaterRuns();
    (await actingAs(ownerUser).post(panelSettingsUrl(workspace, 'panel-update'))).assertSessionHasNoErrors();

    const update = await PanelUpdate.query().sole();
    await artisan('panel:update-claim').expectsOutput(`${update.id} 1.4.0`).assertSuccessful();
    await artisan('panel:update-claim').doesntExpectOutput(`${update.id} 1.4.0`).assertSuccessful();
    expect((await update.fresh())!.status).toBe('running');

    (await actingAs(ownerUser).getJson(panelSettingsUrl(workspace, 'panel-update')))
        .assertOk()
        .assertJsonPath('update.status', 'running')
        .assertJsonPath('update.version', '1.4.0');

    fs.writeFileSync(versionFile, '1.4.0\n');
    await artisan('panel:update-finished', { update: update.id }).assertSuccessful();

    const done = (await update.fresh())!;
    expect(done.status).toBe('done');
    expect(done.finished_at).not.toBeNull();
    const sent = Http.recorded()
        .map(([request]) => request as ClientRequest)
        .filter((r) => r.url().endsWith('/control') && ((r.data() as { control?: { type?: string } }).control?.type ?? null) === 'self_update');
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url().includes(String(machine.uid))).toBe(true);
    expect((sent[0]!.data() as { control: Record<string, unknown> }).control).toMatchObject({ version: 'v0.1.1-pre.37', approved: true });
    expect(await ActivityLine.sentence(await Activity.query().where('action', 'panel.updated').sole())).toBe('ServerOS is on 1.4.0, updated from 1.3.2');
    expect((await Activity.query().where('action', 'machine.daemon_update').sole()).subject).toBe('web-1');

    (await actingAs(ownerUser).get(panelSettingsUrl(workspace, 'general'))).assertInertia((page: AssertableInertia) =>
        page
            .where('panelUpdate.current', '1.4.0')
            .where('panelUpdate.available', false)
            .where('panelUpdate.update.status', 'done')
            .where('panelUpdate.update.from', '1.3.2'),
    );
});

test('an update that fails, comes back on the old version or never finishes says so', async () => {
    await selfHostedPanel();
    const workspace = await WorkspaceFactory.new().create();
    const ownerUser = await owner(workspace);
    await PanelUpdates.check();
    await updaterRuns();

    await actingAs(ownerUser).post(panelSettingsUrl(workspace, 'panel-update'));
    const failed = await PanelUpdate.query().sole();
    await updaterRuns();
    await artisan('panel:update-finished', { update: failed.id, '--failed': 'The update stopped partway.' }).assertSuccessful();
    const failedNow = (await failed.fresh())!;
    expect(failedNow.status).toBe('failed');
    expect(failedNow.error).toBe('The update stopped partway.');
    expect(await ActivityLine.sentence(await Activity.query().where('action', 'panel.update_failed').sole())).toBe('ServerOS couldn’t update to 1.4.0');
    await artisan('panel:update-finished', { update: failed.id }).assertFailed();

    (await actingAs(ownerUser).post(panelSettingsUrl(workspace, 'panel-update'))).assertSessionHasNoErrors();
    const behind = (await PanelUpdate.query().latest('id').first())!;
    await updaterRuns();
    await artisan('panel:update-finished', { update: behind.id }).assertSuccessful();
    const behindNow = (await behind.fresh())!;
    expect(behindNow.status).toBe('failed');
    expect(behindNow.error).toContain('came back on 1.3.2');

    (await actingAs(ownerUser).post(panelSettingsUrl(workspace, 'panel-update'))).assertSessionHasNoErrors();
    const stuck = (await PanelUpdate.query().latest('id').first())!;
    await updaterRuns();
    travel(31).minutes();
    (await actingAs(ownerUser).getJson(panelSettingsUrl(workspace, 'panel-update'))).assertJsonPath('update.status', 'failed').assertJsonPath('updater', false);
    expect((await stuck.fresh())!.error).toContain('/var/log/serveros-panel-update.log');
});

test('the install’s first account sees an update on the home dashboard until one is on its way', async () => {
    await selfHostedPanel();
    const workspace = await WorkspaceFactory.new().create();
    const ownerUser = await owner(workspace);
    const member = await UserFactory.new().create();
    await workspace.members().attach(member.id, { role: 'admin' });
    const home = workspace.url() + '/';

    (await actingAs(ownerUser).get(home)).assertInertia((page: AssertableInertia) => page.where('panelUpdate', null));

    await PanelUpdates.check();
    await updaterRuns();
    (await actingAs(ownerUser).get(home)).assertInertia((page: AssertableInertia) => page.where('panelUpdate', { version: '1.4.0', current: '1.3.2' }));
    (await actingAs(member).get(home)).assertInertia((page: AssertableInertia) => page.where('panelUpdate', null));

    (await actingAs(ownerUser).post(panelSettingsUrl(workspace, 'panel-update'))).assertSessionHasNoErrors();
    (await actingAs(ownerUser).get(home)).assertInertia((page: AssertableInertia) => page.where('panelUpdate', null));
});
