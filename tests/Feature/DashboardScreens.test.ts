/** tests/Feature/DashboardScreensTest.php */
import { WorkspaceRole } from '@/server/enums/WorkspaceRole';
import { UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, pestTest, route } from '@tests/harness';

pestTest(
    'members can open the new dashboard screens',
    {
        'setup guide': ['workspace.setup', 'workspace/SetupGuide'],
        code: ['workspace.code.index', 'workspace/code/WorkspaceCode'],
        'set up code': ['workspace.code.setup', 'workspace/code/SetUpCode'],
        'review changes': ['workspace.code.changes', 'workspace/code/ReviewChanges'],
        help: ['workspace.help', 'workspace/Help'],
    },
    async (name: string, component: string) => {
        const workspace = await WorkspaceFactory.new().create({ slug: 'northwind' });
        const member = await UserFactory.new().create();
        await workspace.members().attach(member, { role: WorkspaceRole.Member });

        (await actingAs(member).get(route(name, workspace)))
            .assertOk()
            .assertInertia((page) => page.component(component).where('workspace.slug', 'northwind'));
    },
);

pestTest(
    'people outside the workspace cannot open the new dashboard screens',
    [['workspace.setup'], ['workspace.code.index'], ['workspace.code.setup'], ['workspace.code.changes'], ['workspace.help']],
    async (name: string) => {
        const workspace = await WorkspaceFactory.new().create({ slug: 'northwind' });

        (await actingAs(await UserFactory.new().create()).get(route(name, workspace))).assertForbidden();
    },
);
