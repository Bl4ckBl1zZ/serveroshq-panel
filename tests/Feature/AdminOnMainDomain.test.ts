/** tests/Feature/AdminOnMainDomainTest.php. */
import { test } from 'vitest';
import { config as readConfig } from '@/server/laravel/config';
import type { User } from '@/server/models/User';
import { UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, assertAuthenticatedAs, testRoute, viewAsUrl, withHeader } from '@tests/harness';

const appUrl = () => String(readConfig('app.url')).replace(/\/+$/, '');

test('admin on the dashboard host goes to the main domain, path and query kept', async () => {
    testRoute('get', 'admin/test-page', () => 'Admin', { middleware: ['web', 'auth', 'verified', 'can:viewAdmin'] });
    const admin = await UserFactory.new().admin().create();
    const workspace = await WorkspaceFactory.new().create();

    (await actingAs(admin).get(`https://${workspace.host()}/admin/test-page?q=ada`)).assertRedirect(`${appUrl()}/admin/test-page?q=ada`);

    (await actingAs(admin).get(`${appUrl()}/admin/test-page`)).assertOk();
});

test('leaving View as works from the workspace being viewed', async () => {
    const admin = await UserFactory.new().admin().create();
    const workspace = await WorkspaceFactory.new().create();
    const sam = (await workspace.related<User>('owner'))!;

    await actingAs(admin).post(viewAsUrl(sam), { reason: 'Checking' });
    (await withHeader('Referer', workspace.url('/machines')).post(`https://${workspace.host()}/admin/return`)).assertRedirect(`${appUrl()}/admin/users/${sam.id}`);
    await assertAuthenticatedAs(admin);
});
