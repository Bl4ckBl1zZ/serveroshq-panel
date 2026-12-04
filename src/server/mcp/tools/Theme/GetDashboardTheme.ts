/** App\Mcp\Tools\Theme\GetDashboardTheme (get_dashboard_theme). */
import { dashboardTheme } from '@/server/support/Theme/DashboardTheme';
import { themeTemplates } from '@/server/support/Theme/ThemeTemplates';
import type { McpContext } from '../../McpContext';
import { Tool } from '../../Tool';
import { ThemeGuide } from './ThemeGuide';

export class GetDashboardTheme extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Theme\\GetDashboardTheme';

    name(): string {
        return 'get_dashboard_theme';
    }

    title(): string {
        return 'Read the dashboard theme';
    }

    description(): string {
        return 'Read the workspace’s custom dashboard CSS: what everyone sees (published), the person’s own unpublished draft, the ready-made templates, the images uploaded for backgrounds, and how to write a theme. Call it before update_dashboard_theme.';
    }

    async handle(context: McpContext): Promise<Record<string, unknown>> {
        const theme = dashboardTheme();
        const workspace = context.workspace;
        const draft = theme.draftOf(workspace, context.user);
        const images = theme.images(workspace);
        const base = draft !== null ? 'Your draft' : workspace.theme_css != null ? 'Published theme' : 'Standard look';

        return {
            summary: base + (images.length > 0 ? `, ${images.length} ${images.length === 1 ? 'image' : 'images'}` : ''),
            published: workspace.theme_css ?? null,
            draft,
            editing: draft !== null ? 'draft' : workspace.theme_css != null ? 'published' : 'standard look',
            templates: themeTemplates()
                .all()
                .map((t) => ({ key: t.key, name: t.name, description: t.description })),
            images: images.map((image) => ({ name: image.name, css: `url(${image.url})` })),
            guide: ThemeGuide.text(),
            themeSettings: context.url('/settings/theme'),
        };
    }
}
