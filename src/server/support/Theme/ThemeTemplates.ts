/**
 * App\Support\Theme\ThemeTemplates (app/Support/Theme/ThemeTemplates.php): ready-made themes in
 * resources/themes, each a CSS file with a name, description and credit in its first comment.
 *
 *   themeTemplates().all();          // in the order people see them
 *   ThemeTemplates.variables(css, 'html.dark');
 */
import fs from 'node:fs';
import path from 'node:path';
import { resourcePath } from '@/server/laravel/paths';

export interface ThemeTemplate {
    key: string;
    name: string;
    description: string;
    credit: string;
    preview: { light: Record<string, string>; dark: Record<string, string> };
    css: string;
}

const ORDER = ['starter', 'catppuccin', 'nord', 'rose-pine', 'gruvbox', 'solarized', 'dracula', 'high-contrast'];

function quote(text: string): string {
    return text.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&');
}

function field(css: string, name: string): string | null {
    const m = new RegExp(`^\\s*\\*\\s*${quote(name)}:\\s*(.+)$`, 'm').exec(css);
    return m ? m[1].trim() : null;
}

function rank(key: string): number {
    const at = ORDER.indexOf(key);
    return at === -1 ? Number.MAX_SAFE_INTEGER : at;
}

export class ThemeTemplates {
    static phpClass = 'App\\Support\\Theme\\ThemeTemplates';

    private cached: ThemeTemplate[] | null = null;

    all(): ThemeTemplate[] {
        if (this.cached !== null) return this.cached;

        const dir = resourcePath('themes');
        const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.css')).sort() : [];
        const templates = files.map((file): ThemeTemplate => {
            const css = fs.readFileSync(path.join(dir, file), 'utf8');
            const key = path.basename(file, '.css');
            return {
                key,
                name: field(css, 'name') ?? key,
                description: field(css, 'description') ?? '',
                credit: field(css, 'credit') ?? '',
                preview: { light: ThemeTemplates.variables(css, 'html:root'), dark: ThemeTemplates.variables(css, 'html.dark') },
                css,
            };
        });
        templates.sort((a, b) => rank(a.key) - rank(b.key));

        return (this.cached = templates);
    }

    find(key: string): ThemeTemplate | null {
        return this.all().find((template) => template.key === key) ?? null;
    }

    keys(): string[] {
        return this.all().map((template) => template.key);
    }

    /** The --ds-* variables a template sets for one mode, without the prefix. */
    static variables(css: string, selector: string): Record<string, string> {
        const block = new RegExp(`^${quote(selector)}\\s*\\{([^}]*)\\}`, 'm').exec(css);
        if (!block) return {};
        const variables: Record<string, string> = {};
        for (const [, name, value] of block[1].matchAll(/--ds-([a-z-]+)\s*:\s*([^;]+);/g)) {
            variables[name] = value.trim();
        }
        return variables;
    }
}

/** app(ThemeTemplates::class). */
export function themeTemplates(): ThemeTemplates {
    return new ThemeTemplates();
}
