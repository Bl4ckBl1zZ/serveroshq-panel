import { validAppearance } from '@/appearance';
import { Str } from '@/server/laravel/str';
import { appearanceDetails } from '@/server/support/Theme/Appearance';
import type { McpContext } from '../../McpContext';
import { Tool } from '../../Tool';

export class GetAppearanceMode extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Theme\\GetAppearanceMode';

    name(): string {
        return 'get_appearance_mode';
    }

    title(): string {
        return 'Read the appearance mode';
    }

    description(): string {
        return 'Whether the person’s own dashboard is in light mode, dark mode or system (it follows their device’s light or dark setting). Also says when the workspace’s theme is made for one mode (--theme-appearance): the dashboard then uses that mode whatever they picked. Change it with set_appearance_mode.';
    }

    handle(context: McpContext): Record<string, unknown> {
        const saved = validAppearance(context.user.appearance);
        const mode = saved ?? 'system';
        const details = appearanceDetails(context, saved ? null : 'They haven’t picked a mode on their account yet, so each browser uses the one it last picked there, or system.');
        return {
            summary: Str.ucfirst(mode) + ' mode' + (details.forced ? `, the theme keeps it ${details.forced}` : ''),
            mode,
            saved: saved !== null,
            ...details,
        };
    }
}
