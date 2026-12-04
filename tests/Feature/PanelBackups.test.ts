/** tests/Feature/PanelBackupsTest.php */
import { beforeEach, expect, test } from 'vitest';
import { artisan } from '@/server/console/kernel';
import { db } from '@/server/db';
import { now } from '@/server/laravel/clock';
import { app } from '@/server/laravel/container';
import { Activity } from '@/server/models/Activity';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { ActivityLine } from '@/server/support/Activity/ActivityLine';
import { SelfHostedEntitlements } from '@/server/support/Entitlements/SelfHostedEntitlements';
import { PanelBackups } from '@/server/support/Updates/PanelBackups';
import { UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, pestTest, type AssertableInertia } from '@tests/harness';

beforeEach(() => {
    config({ 'serveros.install.docker': true });
});

async function backupsPanel(): Promise<void> {
    config({ 'serveros.edition': 'self-hosted' });
    app.forgetInstance('entitlements');
    app.instance('entitlements', new SelfHostedEntitlements());
    await db().updateTable('install_identity').set({ set_up_at: now().toDateTimeString() } as never).where('id', '=', 1).execute();
}

function backupsUrl(workspace: Workspace, path = 'panel-backups'): string {
    return workspace.url() + '/settings/' + path;
}

const owner = async (workspace: Workspace): Promise<User> => (await workspace.owner())!;

test('an install keeps backing up at 03:17 every night, keeping 14, until someone changes it', async () => {
    expect(await PanelBackups.settings()).toStrictEqual({ frequency: 'daily', time: '03:17', weekday: 0, keep: 14 });

    await artisan('panel:backup-schedule').expectsOutput('17 3 * 14').assertSuccessful();
});

test('the install’s first account sees the backup schedule; an admin of the workspace doesn’t, and can’t change it', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const ownerUser = await owner(workspace);
    (await actingAs(ownerUser).get(backupsUrl(workspace, 'general'))).assertInertia((page: AssertableInertia) => page.where('panelBackups', null));
    (await actingAs(ownerUser).put(backupsUrl(workspace), { frequency: 'daily', time: '01:00', keep: 3 })).assertNotFound();

    await backupsPanel();
    (await actingAs(ownerUser).get(backupsUrl(workspace, 'general'))).assertInertia((page: AssertableInertia) =>
        page.where('panelBackups.frequency', 'daily').where('panelBackups.time', '03:17').where('panelBackups.keep', 14),
    );

    const admin = await UserFactory.new().create();
    await workspace.members().attach(admin.id, { role: 'admin' });
    (await actingAs(admin).get(backupsUrl(workspace, 'general'))).assertInertia((page: AssertableInertia) => page.where('panelBackups', null));
    (await actingAs(admin).put(backupsUrl(workspace), { frequency: 'daily', time: '01:00', keep: 3 })).assertNotFound();

    config({ 'serveros.install.docker': false });
    (await actingAs(ownerUser).get(backupsUrl(workspace, 'general'))).assertInertia((page: AssertableInertia) => page.where('panelBackups', null));
    (await actingAs(ownerUser).put(backupsUrl(workspace), { frequency: 'daily', time: '01:00', keep: 3 })).assertNotFound();

    expect((await PanelBackups.settings()).time).toBe('03:17');
});

test('choosing a weekly backup tells the server, and says so in Activity', async () => {
    await backupsPanel();
    const workspace = await WorkspaceFactory.new().create();
    const ownerUser = await owner(workspace);

    (await actingAs(ownerUser).put(backupsUrl(workspace), { frequency: 'weekly', weekday: 0, time: '22:05', keep: 30 })).assertSessionHasNoErrors().assertRedirect();

    expect(await PanelBackups.settings()).toStrictEqual({ frequency: 'weekly', time: '22:05', weekday: 0, keep: 30 });
    await artisan('panel:backup-schedule').expectsOutput('5 22 0 30').assertSuccessful();
    expect(await ActivityLine.sentence(await Activity.query().where('action', 'panel.backups').sole())).toBe(`${ownerUser.name} changed the backup schedule of ServerOS`);

    (await actingAs(ownerUser).put(backupsUrl(workspace), { frequency: 'daily', weekday: 3, time: '00:00', keep: 1 })).assertSessionHasNoErrors();
    await artisan('panel:backup-schedule').expectsOutput('0 0 * 1').assertSuccessful();

    (await actingAs(ownerUser).put(backupsUrl(workspace), { frequency: 'daily', time: '00:00', keep: 1 })).assertSessionHasNoErrors();
    expect(await Activity.query().where('action', 'panel.backups').count()).toBe(2);
});

pestTest(
    'a schedule the server can’t run is refused',
    {
        'a time without two digits': [{ time: '3:17' }, 'time'],
        'past midnight': [{ time: '24:00' }, 'time'],
        'with seconds': [{ time: '03:17:00' }, 'time'],
        words: [{ time: '3am' }, 'time'],
        'keeping none': [{ keep: 0 }, 'keep'],
        'keeping over a year': [{ keep: 366 }, 'keep'],
        'an hourly schedule': [{ frequency: 'hourly' }, 'frequency'],
        'weekly with no day': [{ frequency: 'weekly' }, 'weekday'],
        'a day past Saturday': [{ frequency: 'weekly', weekday: 7 }, 'weekday'],
    } as Record<string, [Record<string, unknown>, string]>,
    async (input, field) => {
        await backupsPanel();
        const workspace = await WorkspaceFactory.new().create();

        (await actingAs(await owner(workspace)).put(backupsUrl(workspace), { frequency: 'daily', time: '03:17', keep: 14, ...input })).assertSessionHasErrors(field);

        await artisan('panel:backup-schedule').expectsOutput('17 3 * 14').assertSuccessful();
        expect(await Activity.query().where('action', 'panel.backups').exists()).toBe(false);
    },
);
