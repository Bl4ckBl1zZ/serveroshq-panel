/**
 * tests/Feature/MobileLayoutTest.php.
 *
 * The root view (app.blade.php) is src/app/layout.tsx here, so the handler's HTML shell doesn't
 * carry the viewport and theme-color tags. viewport() gives what the layout exports for the page.
 */
import { expect, test } from 'vitest';
import { validAppearance } from '@/appearance';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { hasMobileLayout, mobileLayoutViewport } from '@/ui/lib/mobileLayoutHead';
import { WorkspaceFactory } from '@tests/factories';
import { actingAs, config, get, type TestResponse } from '@tests/harness';

const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;

async function newDashboardWorkspace(admin = false): Promise<Workspace> {
    const workspace = await WorkspaceFactory.new().create();
    await (await ownerOf(workspace)).forceFill({ dashboard_design: 'new', is_admin: admin }).save();
    return workspace;
}

const visit = async (workspace: Workspace) => (await actingAs(await ownerOf(workspace)).get(workspace.url() + '/')).assertOk();

/** What layout.tsx puts in the head for this page. */
function head(res: TestResponse, cookie: string | null = null) {
    const page = res.inertiaPage();
    return { on: hasMobileLayout(page), viewport: mobileLayoutViewport(page, validAppearance(cookie)) };
}

test('the phone layout is off unless SERVEROS_MOBILE turns it on, and the page keeps the plain viewport', async () => {
    config({ 'serveros.mobile': false });
    const res = await visit(await newDashboardWorkspace());

    expect(res.inertiaProps('mobileLayout')).toBe(false);
    expect(head(res)).toEqual({ on: false, viewport: {} });
});

test('turned on, the new dashboard gets the phone layout, a viewport that reaches under the notch and the ground colour for the browser', async () => {
    config({ 'serveros.mobile': true });
    const res = await visit(await newDashboardWorkspace());

    expect(res.inertiaProps('mobileLayout')).toBe(true);
    expect(head(res)).toEqual({
        on: true,
        viewport: {
            viewportFit: 'cover',
            themeColor: [
                { color: '#f4f4f8', media: '(prefers-color-scheme: light)' },
                { color: '#0e0d14', media: '(prefers-color-scheme: dark)' },
            ],
        },
    });
});

test('a chosen appearance gives one theme colour to match it', async () => {
    config({ 'serveros.mobile': true });
    const workspace = await newDashboardWorkspace();

    expect(head(await visit(workspace), 'dark').viewport.themeColor).toBe('#0e0d14');

    // The mode saved on the account wins over the cookie, and a theme made for one mode over both.
    await (await ownerOf(workspace)).forceFill({ appearance: 'light' }).save();
    expect(head(await visit(workspace), 'dark').viewport.themeColor).toBe('#f4f4f8');
    await workspace.forceFill({ theme_css: 'html { --theme-appearance: dark; }' }).save();
    expect(head(await visit(workspace)).viewport.themeColor).toBe('#0e0d14');
});

test('people on the classic dashboard keep their layout when it is on', async () => {
    config({ 'serveros.mobile': true });
    const workspace = await WorkspaceFactory.new().create();
    await (await ownerOf(workspace)).forceFill({ dashboard_design: null }).save();
    const res = await visit(workspace);

    expect(res.inertiaProps('mobileLayout')).toBe(false);
    expect(head(res)).toEqual({ on: false, viewport: {} });
});

test('set to staff, only the panel’s admins get it', async () => {
    config({ 'serveros.mobile': 'staff' });

    expect((await visit(await newDashboardWorkspace(true))).inertiaProps('mobileLayout')).toBe(true);
    expect((await visit(await newDashboardWorkspace())).inertiaProps('mobileLayout')).toBe(false);
});

test('signed out, the sign-in page never gets it', async () => {
    config({ 'serveros.mobile': true });
    const res = (await get('/login')).assertOk();

    expect(res.inertiaProps('mobileLayout')).toBe(false);
    expect(head(res)).toEqual({ on: false, viewport: {} });
});
