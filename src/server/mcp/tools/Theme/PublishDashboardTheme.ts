/** App\Mcp\Tools\Theme\PublishDashboardTheme (publish_dashboard_theme). */
import { WorkspacePermission } from '@/server/enums/WorkspacePermission';
import { InvalidArgumentException } from '@/server/models/exceptions';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { dashboardTheme } from '@/server/support/Theme/DashboardTheme';
import type { McpContext } from '../../McpContext';
import { Scopes } from '../../Scopes';
import { Tool } from '../../Tool';
import { ToolError } from '../../ToolError';

export class PublishDashboardTheme extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Theme\\PublishDashboardTheme';

    name(): string {
        return 'publish_dashboard_theme';
    }

    title(): string {
        return 'Publish the dashboard theme';
    }

    description(): string {
        return 'Show the person’s draft theme (from update_dashboard_theme) to everyone in the workspace. Only when the person asks to publish it. An empty draft goes back to the standard look.';
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    override permission(): WorkspacePermission {
        return WorkspacePermission.ManageSettings;
    }

    async handle(context: McpContext): Promise<Record<string, unknown>> {
        let published: boolean;
        try {
            published = await dashboardTheme().publish(context.workspace, context.user, context.via);
        } catch (e) {
            if (e instanceof InvalidArgumentException) throw new ToolError(e.message);
            throw e;
        }
        if (!published) {
            AuditContext.nothingChanged();
            throw new ToolError('There’s no draft to publish. Save one with update_dashboard_theme first.');
        }

        return {
            summary: 'Published for everyone',
            published: true,
            standardLook: context.workspace.theme_css == null,
            themeSettings: context.url('/settings/theme'),
        };
    }
}
