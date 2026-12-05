/** App\Mcp\Tools\Theme\UpdateDashboardTheme (update_dashboard_theme): save the person's draft theme. */
import { WorkspacePermission } from '@/server/enums/WorkspacePermission';
import { Rule, type Rules } from '@/server/laravel/validation';
import { InvalidArgumentException } from '@/server/models/exceptions';
import { dashboardTheme } from '@/server/support/Theme/DashboardTheme';
import { ThemeBuilder } from '@/server/support/Theme/ThemeBuilder';
import { ThemeCss } from '@/server/support/Theme/ThemeCss';
import { themeTemplates } from '@/server/support/Theme/ThemeTemplates';
import type { McpContext } from '../../McpContext';
import { Schema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool } from '../../Tool';
import { ToolError } from '../../ToolError';

type Palette = Record<string, string>;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

export class UpdateDashboardTheme extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Theme\\UpdateDashboardTheme';
    static override notAudited = 'A draft only the person editing sees; publishing it is audited';

    name(): string {
        return 'update_dashboard_theme';
    }

    title(): string {
        return 'Try a dashboard theme';
    }

    description(): string {
        return (
            'Save custom CSS for the dashboard as the person’s draft. Only they see it, on every dashboard page, straight away; nobody else does until it’s published (publish_dashboard_theme, or Publish in Settings › Theme). ' +
            'Send one of: palette (a few colours per mode; ServerOS builds the whole theme from them, the best way to make a new look), template (a template key to start from), changes (find and replace edits to what the person is editing now, best for tweaks), or css (a whole stylesheet you wrote). With palette or template, extra_css is added after, for backgrounds and anything else. Read get_dashboard_theme first.'
        );
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    override permission(): WorkspacePermission {
        return WorkspacePermission.ManageSettings;
    }

    override idempotent(): boolean {
        return true;
    }

    override inputSchema(): Record<string, unknown> {
        return Schema.object({
            css: Schema.string('The whole stylesheet. Empty means the standard look.', null, ThemeCss.MAX_BYTES),
            template: Schema.string('Start from this template instead of sending CSS.', themeTemplates().keys()),
            palette: Schema.object({
                light: this.modeSchema('Colours for light mode. Leave out for a theme that is always dark.'),
                dark: this.modeSchema('Colours for dark mode. Leave out for a theme that is always light.'),
                font: Schema.string(
                    'A font family for the whole dashboard, e.g. JetBrains Mono. Loaded ones: Mona Sans, Inter, Instrument Sans, Schibsted Grotesk, Cabin, Geist Mono; others need font_import.',
                    null,
                    80,
                ),
                font_import: Schema.string('A Google Fonts or Bunny Fonts CSS address that loads the font.', null, 500),
            }),
            extra_css: Schema.string('CSS added after a palette or template: backgrounds, borders, anything else.', null, ThemeCss.MAX_BYTES),
            changes: Schema.array(
                Schema.object(
                    {
                        find: Schema.string('Text that appears exactly once in the current CSS.', null, 4000),
                        replace: Schema.string('What it becomes.', null, 8000),
                    },
                    ['find', 'replace'],
                ),
                'Edits to the CSS the person is editing now, made in order.',
                30,
            ),
        });
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const templates = themeTemplates();
        const palette = args.palette;
        const data = await this.validate(
            args,
            {
                css: ['nullable', 'string', `max:${ThemeCss.MAX_BYTES}`, 'required_without_all:template,changes,palette'],
                palette: ['nullable', 'array'],
                'palette.light': ['nullable', 'array', Rule.requiredIf(() => isObject(palette) && (palette.dark === undefined || palette.dark === null))],
                'palette.dark': ['nullable', 'array'],
                ...UpdateDashboardTheme.colourRules('light'),
                ...UpdateDashboardTheme.colourRules('dark'),
                'palette.font': ['nullable', 'string', 'max:80'],
                'palette.font_import': ['nullable', 'string', 'max:500'],
                extra_css: ['nullable', 'string', `max:${ThemeCss.MAX_BYTES}`],
                template: ['nullable', 'string', 'in:' + templates.keys().join(',')],
                changes: ['nullable', 'array', 'list', 'min:1', 'max:30'],
                'changes.*.find': ['required', 'string', 'min:1', 'max:4000'],
                'changes.*.replace': ['present', 'nullable', 'string', 'max:8000'],
            },
            {
                'css.required_without_all': 'Send a palette, a template key, changes, or css.',
                'palette.*.*.regex': 'Palette colours are hex, like #1e1e2e.',
                'palette.*.*.required_with': 'Each mode in a palette needs background, text and accent.',
                'palette.light.required': 'A palette needs light, dark, or both.',
            },
        );

        const extra = data.extra_css != null ? `\n${String(data.extra_css).trim()}\n` : '';
        let css: string;
        if (data.palette != null) {
            const p = data.palette as Record<string, unknown>;
            css = ThemeBuilder.build(
                UpdateDashboardTheme.colours((p.light ?? null) as Record<string, unknown> | null),
                UpdateDashboardTheme.colours((p.dark ?? null) as Record<string, unknown> | null),
                (p.font ?? null) as string | null,
                (p.font_import ?? null) as string | null,
                String(data.extra_css ?? ''),
            );
        } else if (data.template != null) {
            css = String(templates.find(String(data.template))?.css ?? '') + extra;
        } else if (data.changes != null) {
            css = this.edited(dashboardTheme().editing(context.workspace, context.user), data.changes as { find: string; replace: string | null }[]);
        } else {
            css = String(data.css ?? '');
        }

        try {
            await dashboardTheme().saveDraft(context.workspace, context.user, css);
        } catch (e) {
            if (e instanceof InvalidArgumentException) {
                throw new ToolError(
                    `Nothing was saved. ${e.message} Send it again straight away without that part (leave pictures out if they aren’t uploaded yet), then tell the person what you left out and why.`,
                );
            }
            throw e;
        }

        return {
            summary: 'Draft saved, showing to you now',
            saved: 'draft',
            css: data.changes != null ? css : null,
            bytes: Buffer.byteLength(css, 'utf8'),
            template: data.template ?? null,
            note: 'The person sees this draft now on every dashboard page. Ask what they think; publish only when they say it’s right.',
            themeSettings: context.url('/settings/theme'),
        };
    }

    private edited(css: string, changes: { find: string; replace: string | null }[]): string {
        changes.forEach((change, i) => {
            const found = css.split(change.find).length - 1;
            if (found !== 1) {
                throw new ToolError(
                    `Change ${i + 1}: its find text is in the CSS ${found === 0 ? 'nowhere' : `${found} times`}. Read the current CSS with get_dashboard_theme and use text that appears exactly once, or send the whole css.`,
                );
            }
            css = css.split(change.find).join(String(change.replace ?? ''));
        });
        return css;
    }

    private modeSchema(description: string): Record<string, unknown> {
        const colour = (what: string) => Schema.string(`Hex colour: ${what}`, null, 7);

        return {
            ...Schema.object(
                {
                    background: colour('the page'),
                    text: colour('text'),
                    accent: colour('buttons, links, focus and highlights'),
                    surface: colour('cards, tables and menus (optional)'),
                    panel: colour('behind the page and the sidebar (optional)'),
                    muted: colour('quiet text (optional)'),
                    border: colour('lines (optional)'),
                    accent_text: colour('text on accent buttons (optional)'),
                    green: colour('healthy and running (optional)'),
                    amber: colour('warnings (optional)'),
                    red: colour('errors and down (optional)'),
                },
                ['background', 'text', 'accent'],
            ),
            description,
        };
    }

    private static colours(colours: Record<string, unknown> | null): Palette | null {
        if (colours === null) return null;
        return Object.fromEntries(Object.entries(colours).filter(([key, value]) => ThemeBuilder.COLOURS.includes(key) && typeof value === 'string' && value !== '')) as Palette;
    }

    private static colourRules(mode: string): Rules {
        const rules: Rules = {};
        for (const colour of ThemeBuilder.COLOURS) {
            const needed = ['background', 'text', 'accent'].includes(colour);
            rules[`palette.${mode}.${colour}`] = [needed ? `required_with:palette.${mode}` : 'nullable', 'nullable', `regex:/${ThemeBuilder.HEX.source}/`];
        }
        return rules;
    }
}
