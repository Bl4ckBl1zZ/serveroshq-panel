/** tests/Feature/HelpAndSettingsTest.php */
import { test } from 'vitest';
import type { Request } from '@/server/http/Request';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Extensions, extensions, setExtensions } from '@/server/support/Extensions/Extensions';
import { SettingsItem } from '@/server/support/Extensions/SettingsItem';
import { UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, pestTest, route } from '@tests/harness';

const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;

test('Help hands a package’s props to the page, for the workspace and the person', async () => {
    extensions().addPageProps('workspace/Help', (req: Request, workspace: Workspace | null) => ({
        helpDesk: `${workspace?.slug ?? ''} for ${req.user<User>()?.name ?? ''}`,
    }));
    const workspace = await WorkspaceFactory.new().create({ slug: 'northwind' });
    const member = await UserFactory.new().create({ name: 'Ana Souza' });
    await workspace.members().attach(member, { role: 'viewer' });

    (await actingAs(member).get(route('workspace.help', workspace)))
        .assertOk()
        .assertInertia((page) => page.component('workspace/Help').where('workspace.slug', 'northwind').where('helpDesk', 'northwind for Ana Souza'));
});

test('Help works with nothing added by a package', async () => {
    setExtensions(new Extensions());
    const workspace = await WorkspaceFactory.new().create();

    (await actingAs(await ownerOf(workspace)).get(route('workspace.help', workspace)))
        .assertOk()
        .assertInertia((page) => page.component('workspace/Help').missing('support').has('docsUrl'));
});

test('a settings item can say what its page is for', async () => {
    const ext = extensions();
    ext.addSettingsItem(
        new SettingsItem({
            key: 'ledger-settings',
            label: 'Ledger',
            icon: 'billing',
            path: '/ledger',
            group: 'workspace',
            component: 'workspace/Ledger',
            description: 'Your invoices, in one place.',
        }),
    );
    ext.addSettingsItem(new SettingsItem({ key: 'quiet-settings', label: 'Quiet', icon: 'key', path: '/settings/quiet', group: 'account', component: 'workspace/settings/Quiet' }));
    const workspace = await WorkspaceFactory.new().create();

    (await actingAs(await ownerOf(workspace)).get(route('workspace.settings.general', workspace))).assertInertia((page) =>
        page.where(
            'extensions.settings',
            (items: { key: string; description: string }[]) =>
                items.some((item) => item.key === 'ledger-settings' && item.description === 'Your invoices, in one place.') &&
                items.some((item) => item.key === 'quiet-settings' && item.description === ''),
        ),
    );
});

const NAME = 'every settings page still opens for the workspace’s owner';

pestTest(
    NAME,
    {
        general: ['workspace.settings.general', 'workspace/settings/General'],
        members: ['workspace.members.index', 'workspace/settings/Members'],
        domains: ['workspace.settings.domains', 'workspace/settings/Domains'],
        'status page': ['workspace.settings.status-page', 'workspace/settings/StatusPage'],
        theme: ['workspace.settings.theme', 'workspace/settings/Theme'],
        'machine policies': ['workspace.settings.machine-policies', 'workspace/settings/MachinePolicies'],
        'log storage': ['workspace.settings.log-storage', 'workspace/settings/LogStorage'],
        profile: ['workspace.settings.profile', 'workspace/settings/Profile'],
        appearance: ['workspace.settings.appearance', 'workspace/settings/Appearance'],
        api: ['workspace.settings.api', 'workspace/settings/Api'],
        mcp: ['workspace.settings.mcp', 'workspace/settings/Mcp'],
    },
    async (name: string, component: string) => {
        const workspace = await WorkspaceFactory.new().create();

        (await actingAs(await ownerOf(workspace)).get(route(name, workspace)))
            .assertOk()
            .assertInertia((page) => page.component(component));
    },
);

test('General shares what its alerts, registries and danger zone need', async () => {
    const workspace = await WorkspaceFactory.new().create({ alert_webhook_url: 'https://hooks.slack.com/services/T0/B0/x' });
    await workspace.containerRegistries().create({ host: 'ghcr.io', username: 'acme-bot', password: 'secret' });
    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: 'viewer' });

    (await actingAs(await ownerOf(workspace)).get(route('workspace.settings.general', workspace))).assertInertia((page) =>
        page
            .where('canManageSettings', true)
            .where('canDelete', true)
            .where('alerts.email', true)
            .where('alerts.webhookSet', true)
            .where('alerts.webhook', 'https://hooks.slack.com/services/T0/B0/x')
            .where('registries.0.host', 'ghcr.io')
            .where('registries.0.username', 'acme-bot'),
    );

    (await actingAs(viewer).get(route('workspace.settings.general', workspace))).assertInertia((page) =>
        page.where('canManageSettings', false).where('canDelete', false).where('canManageAlerts', false).where('alerts.webhook', null).where('registries', null).where('github', null),
    );
});
