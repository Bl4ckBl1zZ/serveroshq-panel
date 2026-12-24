/** tests/Feature/PanelHealthRouteTest.php */
import { expect, test, vi } from 'vitest';
import { db } from '@/server/db';
import { Plan } from '@/server/enums/Plan';
import { PANEL_HEALTH_PATH } from '@/server/http/controllers/PanelHealthController';
import { routedUrl } from '@/server/http/middleware/app/ResolveCustomDomain';
import { now } from '@/server/laravel/clock';
import { config as readConfig } from '@/server/laravel/config';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { WorkspaceDomain } from '@/server/models/WorkspaceDomain';
import { WorkspaceStatusPage } from '@/server/models/WorkspaceStatusPage';
import { CustomDomains } from '@/server/support/Domains/CustomDomains';
import { Dashboard } from '@/server/support/Workspaces/Dashboard';
import { WorkspaceFactory } from '@tests/factories';
import { actingAs, call, config, get } from '@tests/harness';

// The restarting screen asks /_health, on whatever host the page is open on, with
// no session, and treats anything but a plain 200 as the panel still being away.

const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;

/** A Scale workspace with a public fleet status page, and these domains, live. */
async function onDomains(domains: { purpose: string; hostname: string | null; path?: string }[]): Promise<Workspace> {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Business).create({ slug: 'acme' });
    const fleet = new WorkspaceStatusPage({ slug: 'acme-status', enabled: true, public: true, show_uptime: true });
    fleet.workspace_id = workspace.id;
    await fleet.save();
    for (const { purpose, hostname, path = null } of domains) {
        await workspace.domains().create({ purpose, hostname, path, state: 'active', status_page_slug: purpose === WorkspaceDomain.STATUS ? 'acme-status' : null });
    }
    await CustomDomains.forget();

    return workspace;
}

test('the health route answers without signing in, and never from a cache', async () => {
    const response = (await get('/_health')).assertOk().assertJson({ ok: true });

    expect(response.headers.get('Cache-Control')).toContain('no-store');
});

test('the health route answers on the panel address and on a workspace subdomain', async () => {
    const workspace = await WorkspaceFactory.new().create();
    (await get(`https://${Dashboard.host()}/_health`)).assertOk();

    (await get(`http://${workspace.slug}.${String(readConfig('app.domain'))}/_health`)).assertOk();
});

test('the health route answers for someone who is signed in, without starting a session', async () => {
    const workspace = await WorkspaceFactory.new().create();

    (await actingAs(await ownerOf(workspace)).get('/_health')).assertOk().assertCookieMissing(String(readConfig('session.cookie')));
});

test.each(['self-hosted', 'cloud'])('the health route answers on a self-hosted panel and on serveros.com (%s)', async (edition) => {
    config({ 'serveros.edition': edition });
    await db().updateTable('install_identity').set({ set_up_at: now().toDateTimeString() } as never).where('id', '=', 1).execute();

    (await get('/_health')).assertOk().assertExactJson({ ok: true });
});

test('the health route says 503 when the database is not answering', async () => {
    // On a custom hostname too: the domain map is read from the same database.
    await onDomains([{ purpose: WorkspaceDomain.DASHBOARD, hostname: 'ops.acme.test' }]);
    const map = vi.spyOn(CustomDomains, 'preload').mockRejectedValue(new Error('gone'));
    const query = vi.spyOn(db(), 'getExecutor').mockImplementation(() => {
        throw new Error('gone');
    });
    try {
        for (const host of [Dashboard.host(), 'ops.acme.test']) {
            const response = (await get(`https://${host}/_health`)).assertStatus(503).assertExactJson({ ok: false });
            expect(response.headers.get('Cache-Control')).toContain('no-store');
        }
        expect(query).toHaveBeenCalledTimes(2);
    } finally {
        query.mockRestore();
        map.mockRestore();
    }
});

test('a custom dashboard domain whose status page is saved at /health still answers the probe', async () => {
    await onDomains([
        { purpose: WorkspaceDomain.DASHBOARD, hostname: 'ops.acme.test' },
        { purpose: WorkspaceDomain.STATUS, hostname: null, path: 'health' },
    ]);

    // The status page is still served at its saved path, and the probe is not shadowed by it.
    (await get('https://ops.acme.test/health')).assertOk().assertInertia((page) => page.component('status/Show'));
    (await get('https://ops.acme.test/_health')).assertOk().assertExactJson({ ok: true });
});

test('a status page on its own hostname answers the probe too', async () => {
    await onDomains([{ purpose: WorkspaceDomain.STATUS, hostname: 'status.acme.test' }]);

    (await get('https://status.acme.test/')).assertOk();
    (await get('https://status.acme.test/_health')).assertOk().assertExactJson({ ok: true });
    // The proxy picks page or dispatch by this: the probe is no page of the status page.
    // And it says so without the domain map, which can be slow while the panel comes back.
    const resolve = vi.spyOn(CustomDomains, 'resolve');
    try {
        expect(await routedUrl('GET', 'https://status.acme.test/_health')).toBe('https://status.acme.test/_health');
        expect(resolve).not.toHaveBeenCalled();
    } finally {
        resolve.mockRestore();
    }
});

test('a HEAD probe is answered on custom hostnames too, for uptime checks', async () => {
    await onDomains([
        { purpose: WorkspaceDomain.DASHBOARD, hostname: 'ops.acme.test' },
        { purpose: WorkspaceDomain.STATUS, hostname: 'status.acme.test' },
    ]);

    for (const host of ['ops.acme.test', 'status.acme.test', Dashboard.host()]) {
        (await call('HEAD', `https://${host}/_health`)).assertOk();
    }
});

test('the probe path cannot be saved as a status page path', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Business).create({ slug: 'acme' });

    (await actingAs(await ownerOf(workspace)).post(Dashboard.url('acme', '/settings/domains'), { purpose: WorkspaceDomain.STATUS, path: PANEL_HEALTH_PATH })).assertSessionHasErrors({
        path: 'Use a short path of letters, numbers and dashes, like status, that the dashboard doesn’t use.',
    });

    expect(await workspace.domains().count()).toBe(0);
});
