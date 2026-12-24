/** tests/Feature/PanelRestartScreenEditionTest.php */
import { expect, test } from 'vitest';
import { db } from '@/server/db';
import { now } from '@/server/laravel/clock';
import type { User } from '@/server/models/User';
import { WorkspaceFactory } from '@tests/factories';
import { actingAs, config, get, route } from '@tests/harness';

// The restarting screen runs on self-hosted panels and not on serveros.com, where a
// deploy is a quick reload and a proxy's real error page should stay visible. The
// page gets the edition as a shared prop and the screen reads it. (/_health
// answers on both editions.)

async function installEdition(edition: string): Promise<void> {
    config({ 'serveros.edition': edition });
    await db().updateTable('install_identity').set({ set_up_at: now().toDateTimeString() } as never).where('id', '=', 1).execute();
}

test('the page is told it runs on a self-hosted panel', async () => {
    await installEdition('self-hosted');
    const workspace = await WorkspaceFactory.new().create();

    (await actingAs((await workspace.related<User>('owner'))!).get(workspace.url())).assertInertia((page) => page.where('selfHostedEdition', true));
});

test('the page is told it does not run on a self-hosted panel on serveros.com', async () => {
    await installEdition('cloud');
    const workspace = await WorkspaceFactory.new().create();

    (await actingAs((await workspace.related<User>('owner'))!).get(workspace.url())).assertInertia((page) => page.where('selfHostedEdition', false));
});

test('a guest page gets the flag too', async () => {
    await installEdition('self-hosted');
    await WorkspaceFactory.new().create();

    const response = await get(route('login'));
    response.assertInertia((page) => page.where('selfHostedEdition', true));
    expect(response.status).toBe(200);
});
