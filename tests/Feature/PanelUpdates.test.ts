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
import { extensions } from '@/server/support/Extensions/Extensions';
import { MachinePolicies } from '@/server/support/Machines/MachinePolicies';
import { PanelUpdates } from '@/server/support/Updates/PanelUpdates';
import { releaseExcerpt } from '@/server/support/Updates/ReleaseNotes';
import { MachineFactory, UserFactory, WorkspaceFactory, WorkspaceInvitationFactory } from '@tests/factories';
import { actingAs, type AssertableInertia, config, post, route, travel, travelTo } from '@tests/harness';

const PANEL_RELEASES = 'https://api.github.com/repos/serveroshq/panel/releases?per_page=100';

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

function releaseList(releases: Record<string, unknown>[]) {
    Http.swap(new Factory());
    Http.fake({ [PANEL_RELEASES]: Http.response(releases) });
}

test('What’s new reads the last ten stable releases without fetching during a page request', async () => {
    await selfHostedPanel();
    const workspace = await WorkspaceFactory.new().create();
    const user = await owner(workspace);
    releaseList([
        ...Array.from({ length: 11 }, (_, i) => ({ tag_name: `v1.0.${i + 1}` })),
        { tag_name: 'v1.3.0', draft: true },
        { tag_name: 'v1.4.0', prerelease: true },
        { tag_name: 'v1.5.0-beta' },
        { tag_name: 'v1.2.0', name: 'Faster deploys', html_url: 'https://github.com.evil.example/release', body: '## Changes\n* Faster **deploys**, by @a and @b\n## Upgrading\nStep one' },
    ]);
    const page = () => actingAs(user).get(workspace.url());
    (await page()).assertInertia((p: AssertableInertia) => p.where('changelog', null));
    Http.assertNothingSent();
    await PanelUpdates.check();
    for (let i = 0; i < 2; i++) {
        (await page()).assertInertia((p: AssertableInertia) => p
            .where('changelogLinks.page', 'https://github.com/serveroshq/panel/releases/latest')
            .where('changelogLinks.feed', 'https://github.com/serveroshq/panel/releases.atom')
            .where('changelog.unread', 0).has('changelog.latest', 10)
            .where('changelog.latest.0.title', 'Faster deploys')
            .where('changelog.latest.0.summary', 'Faster deploys.')
            .where('changelog.latest.0.url', 'https://github.com/serveroshq/panel/releases')
            .where('changelog.latest.1.title', 'ServerOS 1.0.11')
            .where('changelog.latest.9.slug', '1.0.3'));
    }
    Http.assertSentCount(1);
    panelReleases('', false);
    await PanelUpdates.check();
    expect(await PanelUpdates.whatsNew()).toHaveLength(10);
    extensions().addSharedProps(() => ({ changelog: () => ({ unread: 2, latest: [] }) }));
    (await page()).assertInertia((p: AssertableInertia) => p.where('changelog', { unread: 2, latest: [] }));
});

test('release excerpts omit tags, links, images, code and boilerplate', () => {
    expect(releaseExcerpt('<script>alert(1)</script><img src=x>\n[Click me](javascript:alert(1))\n<a href="https://evil.example">Update now</a> and ![pixel](https://evil.example/p.png)\n```\ncode\n```')).toBe('Click me. Update now and.');
    expect(releaseExcerpt('## Changes\n* Add backups by @someone in https://github.com/a/pull/1\n**Full Changelog**: https://github.com/a/b')).toBe('Add backups.');
    expect(releaseExcerpt('word '.repeat(200)).length).toBeLessThanOrEqual(240);
    expect(releaseExcerpt('## Changes')).toBe('');
});

async function updateAdmin() {
    await selfHostedPanel();
    const workspace = await WorkspaceFactory.new().create();
    const user = await owner(workspace);
    await updaterRuns();
    await PanelUpdates.check();
    return { workspace, user, url: panelSettingsUrl(workspace, 'panel-update') };
}

test('only stable releases can be selected and the host must come back on the exact choice', async () => {
    const { user, url } = await updateAdmin();
    releaseList(['v2026.12.15', 'v2026.12.15.1', 'v2026.12.16\n', 'v2026.12.15', 'v1.0.0'].map((tag_name) => ({ tag_name })));
    await PanelUpdates.check();
    releaseList([{ tag_name: 'v2026.12.17', prerelease: true }]);
    await PanelUpdates.check();
    (await actingAs(user).getJson(url)).assertJsonPath('upgrades', ['2026.12.15.1', '2026.12.15']).assertJsonPath('rollback', null);
    for (const version of ['1.0.0', '2026.12.16', 'latest', '2026.12.17']) {
        (await actingAs(user).post(url, { version, confirm_rollback: true })).assertSessionHasErrors('update');
    }
    (await actingAs(user).post(url, { version: '2026.12.15' })).assertSessionHasNoErrors();
    const claimed = await PanelUpdates.claim();
    expect(claimed?.version).toBe('2026.12.15');
    fs.writeFileSync(versionFile, '2026.12.15.1');
    await PanelUpdates.finish(claimed!);
    expect((await claimed!.refresh()).status).toBe(PanelUpdate.FAILED);
});

test('only the previous release can be rolled back to, with confirmation', async () => {
    const { user, url } = await updateAdmin();
    releaseList(['v1.0.0', 'v1.3.2', 'v1.3.1'].map((tag_name) => ({ tag_name })));
    await PanelUpdates.check();
    (await actingAs(user).getJson(url)).assertJsonPath('available', false).assertJsonPath('rollback', '1.3.1');
    (await actingAs(user).post(url, { version: '1.3.1' })).assertSessionHasErrors('update');
    (await actingAs(user).post(url, { version: '1.0.0', confirm_rollback: true })).assertSessionHasErrors('update');
    (await actingAs(user).post(url, { version: '1.3.1', confirm_rollback: true })).assertSessionHasNoErrors();
    expect((await PanelUpdates.claim())?.version).toBe('1.3.1');
});

test('a scheduled update waits until its UTC start and blocks other requests', async () => {
    const { user, url } = await updateAdmin();
    const due = now().addDay().startOfMinute();
    const offsetTime = due.addMinutes(330).toIso8601String().replace('+00:00', '+05:30');
    (await actingAs(user).post(url, { run_at: offsetTime })).assertSessionHasNoErrors();
    const update = await PanelUpdate.query().sole();
    expect(update.run_at?.getTime()).toBe(due.getTime());
    (await actingAs(user).post(url)).assertSessionHasErrors('update');
    travelTo(due.subSecond());
    expect(await PanelUpdates.claim()).toBeNull();
    (await actingAs(user).getJson(url)).assertJsonPath('update.runAt', due.toIso8601String());
    travelTo(due);
    expect((await PanelUpdates.claim())?.id).toBe(update.id);
    (await actingAs(user).post(`${url}/${update.id}/cancel`)).assertSessionHasErrors('update');
});

test('invalid, past and distant times never queue immediate updates', async () => {
    const { user, url } = await updateAdmin();
    for (const run_at of ['invalid', now().subMinute().toISOString(), now().addDays(31).toISOString()]) {
        (await actingAs(user).post(url, { run_at })).assertSessionHasErrors('run_at');
    }
    expect(await PanelUpdate.query().count()).toBe(0);
});

test('only an install admin can cancel a waiting schedule and release its slot', async () => {
    const { workspace, user, url } = await updateAdmin();
    const member = await UserFactory.new().create();
    await workspace.members().attach(member.id, { role: 'admin' });
    const update = await PanelUpdates.request(workspace, user, null, false, now().addHour());
    const cancel = `${url}/${update.id}/cancel`;
    (await actingAs(member).post(cancel)).assertNotFound();
    (await actingAs(user).post(cancel)).assertSessionHasNoErrors();
    expect((await update.refresh()).status).toBe(PanelUpdate.CANCELLED);
    expect(await PanelUpdates.cancel(await PanelUpdates.request(workspace, user))).toBe(false);
    expect(await ActivityLine.sentence(await Activity.query().where('action', 'panel.update_cancelled').sole())).toContain('cancelled the update to ServerOS');
});

test('requests use an install-wide lock and cannot run after the panel changes version', async () => {
    const { workspace, user } = await updateAdmin();
    await Cache.lock('panel-updates:request', 30).get(async () => {
        await expect(PanelUpdates.request(workspace, user)).rejects.toThrow('An update is already on its way.');
    });
    const update = await PanelUpdates.request(workspace, user);
    fs.writeFileSync(versionFile, '1.5.0');
    expect(await PanelUpdates.claim()).toBeNull();
    expect((await update.refresh()).status).toBe(PanelUpdate.FAILED);
});

test('a missed schedule expires thirty minutes after its start', async () => {
    const { workspace, user } = await updateAdmin();
    const update = await PanelUpdates.request(workspace, user, null, false, now().addHour());
    travel(89).minutes();
    await PanelUpdates.expireStale();
    expect((await update.refresh()).status).toBe(PanelUpdate.REQUESTED);
    travel(2).minutes();
    expect(await PanelUpdates.claim()).toBeNull();
    expect((await update.refresh()).status).toBe(PanelUpdate.FAILED);
});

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

test('releases named for their day come after the numbered ones, and a second one that day after the first', async () => {
    await selfHostedPanel();
    const checked = async (running: string, released: string) => {
        fs.writeFileSync(versionFile, running + '\n');
        panelReleases(released);
        await artisan('panel:check-updates').assertSuccessful();

        return (await PanelUpdates.available())?.version ?? null;
    };

    expect(await checked('4.1.0', 'v2026.12.15')).toBe('2026.12.15');
    expect(await checked('2026.12.15', 'v2026.12.15.1')).toBe('2026.12.15.1');
    expect(await checked('2026.12.15.1', 'v2027.1.5')).toBe('2027.1.5');
    expect(await checked('2027.1.5', 'v2026.12.15.1')).toBeNull();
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
