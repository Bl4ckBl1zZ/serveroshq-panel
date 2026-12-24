/**
 * tests/Feature/Settings/DashboardDesignTest.php. Two differences: the fork has no boot screen (the
 * server renders the page, so there's nothing to cover), and its migration puts the accounts it
 * finds on the new dashboard (see tests/Unit/Database/Migrations.test.ts).
 */
import { expect, test } from 'vitest';
import { wearsNewDashboard } from '@/ui/lib/dashNewHead';
import { UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, put } from '@tests/harness';

const URL = '/settings/appearance/dashboard';

test('anyone can swap to the new dashboard and back to the classic one', async () => {
    const user = await UserFactory.new().create();
    expect((await user.refresh()).dashboard_design).toBeNull();

    (await actingAs(user).from('/settings/appearance').put(URL, { design: 'new' })).assertRedirect('/settings/appearance');
    expect((await user.refresh()).dashboard_design).toBe('new');

    (await actingAs(user).put(URL, { design: 'classic' })).assertRedirect();
    expect((await user.refresh()).dashboard_design).toBeNull();
});

test('only the known designs are accepted', async () => {
    const user = await UserFactory.new().create();

    (await actingAs(user).put(URL, { design: 'retro' })).assertSessionHasErrors('design');

    expect((await user.refresh()).dashboard_design).toBeNull();
});

test('guests cannot change it', async () => {
    (await put(URL, { design: 'new' })).assertRedirect();
});

test('the dashboard knows which design to draw', async () => {
    const user = await UserFactory.new().create({ dashboard_design: 'new' });
    const workspace = await WorkspaceFactory.new().create();
    await workspace.members().attach(user, { role: 'owner' });

    (await actingAs(user).get(`${workspace.url()}/settings/appearance`))
        .assertOk()
        .assertInertia((page) => page.component('workspace/settings/Appearance').where('auth.user.dashboard_design', 'new'));
});

test('the new dashboard wears the website’s colours from the first paint, and the classic one does not', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const modern = await UserFactory.new().create({ dashboard_design: 'new' });
    const classic = await UserFactory.new().create();
    await workspace.members().attach(modern, { role: 'owner' });
    await workspace.members().attach(classic, { role: 'member' });

    const wears = async (user: typeof modern) => {
        const page = (await actingAs(user).get(`${workspace.url()}/settings/appearance`)).assertOk();

        // The function src/app/layout.tsx asks before it writes <html>.
        return wearsNewDashboard({ component: 'workspace/settings/Appearance', props: page.inertiaProps() as Record<string, unknown> });
    };

    expect(await wears(modern)).toBe(true);
    expect(await wears(classic)).toBe(false);
    expect(wearsNewDashboard({ component: 'auth/Login', props: { auth: { user: { dashboard_design: 'new' } } } })).toBe(false);
    expect(wearsNewDashboard({ component: 'workspace/Home', props: { auth: { user: null } } })).toBe(false);
});
