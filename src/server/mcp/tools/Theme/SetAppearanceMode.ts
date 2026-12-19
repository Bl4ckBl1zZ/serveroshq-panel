import { appearanceModes, validAppearance } from '@/appearance';
import { scoped } from '@/server/context';
import { Impersonation } from '@/server/http/impersonation';
import type { Request } from '@/server/http/Request';
import { Str } from '@/server/laravel/str';
import { Rule } from '@/server/laravel/validation';
import { appearanceDetails, saveAppearance } from '@/server/support/Theme/Appearance';
import type { McpContext } from '../../McpContext';
import { Schema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool } from '../../Tool';
import { ToolError } from '../../ToolError';

export class SetAppearanceMode extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Theme\\SetAppearanceMode';
    static override notAudited = 'Personal: light, dark or system for your own dashboard';

    name(): string {
        return 'set_appearance_mode';
    }

    title(): string {
        return 'Change appearance';
    }

    override callTitle(args: Record<string, unknown>): string {
        const mode = validAppearance(args.mode);
        return mode ? 'Change appearance to ' + Str.ucfirst(mode) : this.title();
    }

    description(): string {
        return 'Switch the person’s own dashboard to light mode, dark mode, or system (it follows their device’s light or dark setting, and changes when the device does). For “Set my theme to system mode”, send mode: system. Saves their own choice, as the appearance switch in the dashboard does. It never changes the workspace’s theme or anyone else’s setting. For colours and fonts, use update_dashboard_theme.';
    }

    override inputSchema() {
        return Schema.object({ mode: Schema.string('system, light or dark.', [...appearanceModes]) }, ['mode']);
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    override permission(): null {
        return null;
    }

    override idempotent(): boolean {
        return true;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const { mode } = await this.validate(args, { mode: ['required', 'string', Rule.in([...appearanceModes])] }, {
            'mode.required': 'Say which mode: system, light or dark.',
            'mode.in': 'mode must be system, light or dark.',
        }) as { mode: string };
        const req = scoped<Request>('request');
        if (req && Impersonation.active(req)) {
            throw new ToolError('You’re viewing as this person, so their appearance setting is off limits. Nothing was saved.');
        }

        const previous = validAppearance(context.user.appearance);
        await saveAppearance(context.user, mode);
        const details = appearanceDetails(context, mode === 'system' ? 'The dashboard follows their device’s light or dark setting, and changes when it does.' : null);
        return {
            summary: (previous === mode ? 'Appearance was already ' : 'Appearance set to ') + Str.ucfirst(mode) + (details.forced ? `, but the theme keeps it ${details.forced}` : ''),
            previous,
            mode,
            ...details,
        };
    }
}
