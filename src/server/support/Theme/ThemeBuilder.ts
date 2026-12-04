/**
 * App\Support\Theme\ThemeBuilder (app/Support/Theme/ThemeBuilder.php): a dashboard theme's CSS
 * from a palette (background, text and accent at least), for light, dark or both.
 *
 *   ThemeBuilder.build({ background: '#fff', text: '#111', accent: '#2563eb' }, null, 'Inter');
 */
type Palette = Record<string, string>;

const STATUS = {
    light: { green: '#15803d', amber: '#b45309', red: '#b42318' },
    dark: { green: '#4ade80', amber: '#fbbf24', red: '#f87171' },
} as const;

function mix(a: string, percent: number, b: string): string {
    return `color-mix(in srgb, ${a} ${percent}%, ${b})`;
}

function fontFamily(font: string): string {
    const name = font.replace(/["';{}]/g, '').trim();
    return `'${name}', ui-sans-serif, system-ui, sans-serif`;
}

function luminance(hex: string): number {
    let h = hex.replace(/^#+/, '');
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    const channels = (h.match(/.{1,2}/g) ?? []).map((pair) => {
        const c = (Number.parseInt(pair, 16) || 0) / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * (channels[0] ?? 0) + 0.7152 * (channels[1] ?? 0) + 0.0722 * (channels[2] ?? 0);
}

function roles(p: Palette, dark: boolean): Record<string, string> {
    const bg = p.background;
    const text = p.text;
    const surface = p.surface ?? (dark ? mix(text, 5, bg) : mix('#ffffff', 70, bg));
    const accent = p.accent;
    const status = STATUS[dark ? 'dark' : 'light'];

    return {
        bg0: p.panel ?? (dark ? mix('#000000', 30, bg) : mix(text, 6, bg)),
        bg1: bg,
        bg2: surface,
        bg3: mix(text, 8, surface),
        bg4: mix(text, 14, surface),
        line1: p.border ?? mix(text, 14, surface),
        line2: mix(text, 22, surface),
        line3: mix(text, 34, surface),
        fg: text,
        fg2: mix(text, 85, surface),
        fg3: p.muted ?? mix(text, 65, surface),
        fg4: mix(text, 48, surface),
        accent,
        on: p.accent_text ?? (luminance(accent) > 0.45 ? '#0a0a0a' : '#ffffff'),
        green: p.green ?? status.green,
        amber: p.amber ?? status.amber,
        red: p.red ?? status.red,
    };
}

function block(selector: string, p: Record<string, string>, dark: boolean): string {
    const t: Record<string, string> = {
        panel: p.bg0, sidebar: p.bg0, frame: p.bg1, card: p.bg2,
        field: dark ? p.bg1 : p.bg2, subtle: p.bg1,
        hover: p.bg3, 'row-hover': mix(p.bg3, 50, p.bg2), active: p.bg4,
        avatar: p.bg4, 'segment-track': p.bg0, 'segment-thumb': dark ? p.bg4 : p.bg2,
        divider: p.line1, border: p.line1, 'border-strong': p.line2,
        'border-stronger': p.line3, 'border-hover': p.line3, 'border-focus': p.line3,
        'panel-ring': p.line1,
        text: p.fg, 'text-strong': p.fg, 'text-secondary': p.fg2, 'text-muted': p.fg3,
        'text-faint': p.fg4, 'text-subtle': p.fg4,
        inverse: p.fg, 'inverse-text': p.bg2, code: p.bg1,
        ring: p.accent, accent: p.accent, 'accent-strong': mix(p.accent, 82, p.fg),
        'accent-soft': mix(p.accent, 60, p.bg2), 'accent-bg': mix(p.accent, 14, p.bg2),
        'accent-border': mix(p.accent, 40, p.bg2), 'accent-glow': mix(p.accent, 45, 'transparent'),
        blue: p.accent, 'blue-strong': mix(p.accent, 82, p.fg), 'blue-bg': mix(p.accent, 14, p.bg2),
        'blue-border': mix(p.accent, 40, p.bg2),
    };
    for (const c of ['green', 'amber', 'red']) {
        t[c] = p[c];
        t[`${c}-strong`] = mix(p[c], 82, p.fg);
        t[`${c}-bg`] = mix(p[c], 14, p.bg2);
        t[`${c}-border`] = mix(p[c], 38, p.bg2);
    }
    const more: Record<string, string> = {
        scrollbar: p.line3, 'shimmer-base': p.bg3, 'shimmer-sheen': mix(p.fg, 8, 'transparent'),
        menu: p.bg2, 'menu-icon': p.fg3, 'menu-rule': p.line1, 'menu-hover': p.bg3,
        'choice-bg': p.bg2, 'choice-text': p.fg2, 'choice-text-hover': p.fg, 'choice-selected-bg': p.bg3,
        'button-bg': p.bg2, 'button-text': p.fg2, 'button-text-hover': p.fg,
        'modal-bg': p.bg2, 'tray-bg': p.bg1, 'tray-tile-bg': p.bg2,
        'nav-active-bg': dark ? p.bg4 : p.bg2, 'bar-bg': p.line1,
        'primary-bg': p.accent, 'primary-bg-hover': mix(p.accent, 85, p.fg),
        'primary-border': mix(p.accent, 80, p.fg), 'primary-border-hover': mix(p.accent, 70, p.fg),
        'primary-text': p.on,
        chart: p.accent, 'chart-warn': p.amber, 'chart-hot': p.red, 'chart-empty': p.line1,
    };
    // $t += [...]: keys already set stay.
    for (const [key, value] of Object.entries(more)) if (!(key in t)) t[key] = value;

    const lines = [`${selector} {`];
    for (const [name, value] of Object.entries(t)) lines.push(`    --ds-${name}: ${value};`);
    lines.push(
        '}', '',
        `${selector} .ds-tile,`, `${selector} .ds-tray > .ds-tile {`,
        `    --tile-bg: ${p.bg2};`, `    --tile-head: ${p.bg2};`, `    --tile-inner: ${p.bg1};`,
        `    --tile-edge: ${p.line1};`, `    --tile-rule: ${p.line1};`, '    --tile-inset: transparent;', '}', '',
        `${selector} .workspace-panel {`, `    --primary: ${p.accent};`, `    --primary-foreground: ${p.on};`, '}',
    );

    return lines.join('\n');
}

export const ThemeBuilder = {
    HEX: /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/,

    /** The colours a palette can name; background, text and accent are needed. */
    COLOURS: ['background', 'panel', 'surface', 'text', 'muted', 'border', 'accent', 'accent_text', 'green', 'amber', 'red'] as readonly string[],

    build(light: Palette | null, dark: Palette | null, font: string | null = null, fontImport: string | null = null, extra = ''): string {
        const css: string[] = [];
        if (fontImport !== null && fontImport !== '') {
            css.push(`@import url('${fontImport.replaceAll("'", '%27')}');`);
        }

        const only = light === null && dark !== null ? 'dark' : dark === null && light !== null ? 'light' : null;
        if (only !== null || font) {
            const root = [only !== null ? `    --theme-appearance: ${only};` : null, font ? `    --font-ui: ${fontFamily(font)};` : null].filter((line): line is string => line !== null);
            css.push(`html:root {\n${root.join('\n')}\n}`);
        }

        if (light !== null) css.push('/* Light mode */\n\n' + block('html:root', roles(light, false), false));
        if (dark !== null) css.push('/* Dark mode */\n\n' + block('html.dark', roles(dark, true), true));
        if (extra.trim() !== '') css.push(extra.trim());

        return css.join('\n\n') + '\n';
    },
};
