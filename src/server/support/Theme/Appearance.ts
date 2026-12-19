import { forcedAppearance } from '@/appearance';
import { scoped } from '@/server/context';
import type { Request } from '@/server/http/Request';
import type { McpContext } from '@/server/mcp/McpContext';
import type { User } from '@/server/models/User';
import { DashboardTheme, dashboardTheme } from './DashboardTheme';

export async function saveAppearance(user: User, mode: string): Promise<void> {
    // One atomic update, so two saves never share a version.
    await user.increment('appearance_version', 1, { appearance: mode });
}

export function appearanceDetails(context: McpContext, note: string | null) {
    const req = scoped<Request>('request');
    const off = req?.hasSession() && req.session().get(DashboardTheme.OFF_SESSION) === true;
    const draft = dashboardTheme().draftOf(context.workspace, context.user);
    const forced = off ? null : forcedAppearance(draft ?? context.workspace.theme_css);
    const forcedBy = forced ? (draft !== null ? 'draft' : 'published') : null;
    if (forced) {
        const theme = forcedBy === 'draft' ? 'Their draft theme' : 'The workspace’s theme';
        note = [note, `${theme} is made for ${forced} mode, so the dashboard shows ${forced} mode whatever they pick, until the theme changes. Their choice is saved and applies once it does.`].filter(Boolean).join(' ');
    }
    return { forced, forcedBy, note, appearanceSettings: context.url('/settings/appearance') };
}
