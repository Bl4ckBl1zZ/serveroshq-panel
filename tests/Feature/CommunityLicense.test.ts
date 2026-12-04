/** tests/Feature/CommunityLicenseTest.php */
import { beforeEach, expect, test } from 'vitest';
import { Feature } from '@/server/enums/Feature';
import { hasRoute } from '@/server/http/router';
import { app } from '@/server/laravel/container';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Extensions, extensions, setExtensions } from '@/server/support/Extensions/Extensions';
import { SettingsItem } from '@/server/support/Extensions/SettingsItem';
import { CommunityLicense } from '@/server/support/Licensing/CommunityLicense';
import { UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, get } from '@tests/harness';

beforeEach(() => {
    config({ 'serveros.coming_soon': false });
});

function communityLicenseInstall(edition: string, packageLicensePage = false): void {
    config({ 'serveros.edition': edition });
    app.forgetInstance('entitlements');

    const ext = setExtensions(new Extensions());
    CommunityLicense.register(ext);
    if (packageLicensePage) {
        ext.addSettingsItem(
            new SettingsItem({
                key: 'license',
                label: 'License',
                icon: 'key',
                path: '/settings/license',
                group: 'workspace',
                component: 'workspace/settings/License',
            }),
        );
        ext.routes(Extensions.WORKSPACE, (r) => {
            r.get('settings/license', () => 'the package’s page').name('workspace.settings.license');
        });
    }

    ext.reloadRoutes();
}

function communityLicenseUrl(workspace: Workspace, path = '/settings/license'): string {
    return workspace.url() + path;
}

async function communityLicenseSettingsKeys(workspace: Workspace, user: User): Promise<string[]> {
    return (await extensions().settingsFor(workspace, user)).map((item) => item.key);
}

const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;

test('a self-hosted install built from source has its own License page, saying how to get the paid features', async () => {
    communityLicenseInstall('self-hosted');
    config({ 'serveros.install.docker': true });
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);

    expect(await communityLicenseSettingsKeys(workspace, owner)).toEqual(['community-license']);

    (await actingAs(owner).get(communityLicenseUrl(workspace)))
        .assertOk()
        .assertInertia((page) =>
            page
                .component('workspace/settings/CommunityLicense')
                .where('image', 'ghcr.io/serveroshq/panel:latest')
                .where('docker', true)
                .where('paidFeatures', ['custom_roles', 'sso', 'scim', 'custom_domains', 'own_log_storage', 'fleet_status_page']),
        );

    (await get(communityLicenseUrl(workspace, '/settings/members'))).assertInertia((page) =>
        page.where('extensions.settings.0.key', 'community-license').where('extensions.settings.0.path', '/settings/license'),
    );

    for (const feature of CommunityLicense.paidFeatures()) {
        expect(workspace.hasFeature(Feature.from(feature))).toBe(false);
    }

    const member = await UserFactory.new().create();
    await workspace.members().attach(member, { role: 'member' });
    expect(await communityLicenseSettingsKeys(workspace, member)).toEqual([]);
});

test('serveros.com never shows it', async () => {
    communityLicenseInstall('cloud');
    const workspace = await WorkspaceFactory.new().create();

    expect(await communityLicenseSettingsKeys(workspace, await ownerOf(workspace))).toEqual([]);
    expect(hasRoute('workspace.settings.license')).toBe(false);

    (await actingAs(await ownerOf(workspace)).get(communityLicenseUrl(workspace))).assertNotFound();
});

test('a package with its own License page takes its place', async () => {
    communityLicenseInstall('self-hosted', true);
    const workspace = await WorkspaceFactory.new().create();

    expect(CommunityLicense.shown()).toBe(false);
    expect(await communityLicenseSettingsKeys(workspace, await ownerOf(workspace))).toEqual(['license']);

    (await actingAs(await ownerOf(workspace)).get(communityLicenseUrl(workspace))).assertOk().assertSee('the package’s page');
});
