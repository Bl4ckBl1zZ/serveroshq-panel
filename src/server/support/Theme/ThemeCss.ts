/**
 * App\Support\Theme\ThemeCss (app/Support/Theme/ThemeCss.php): whether a dashboard theme's
 * CSS can be used. It may load only fonts from the font services, images uploaded for
 * themes and the panel's own images.
 *
 *   ThemeCss.problem('a { background: url(https://evil.test/x.png) }')  // why not, or null
 */
import { config } from '@/server/laravel/config';
import { parseUrlHost } from '@/server/laravel/php';

/** mb_strimwidth($text, 0, $width, '…') for text without wide characters. */
function strimwidth(text: string, width: number, marker: string): string {
    const chars = Array.from(text);
    return chars.length <= width ? text : chars.slice(0, width - Array.from(marker).length).join('') + marker;
}

export const ThemeCss = {
    MAX_BYTES: 40_000,

    /** Font services a theme may load from: they serve fonts and font CSS only. */
    FONT_HOSTS: ['fonts.googleapis.com', 'fonts.gstatic.com', 'fonts.bunny.net'] as readonly string[],

    /** Hosts a theme may load from: the font services and this panel. */
    allowedHosts(): string[] {
        const own = [parseUrlHost(String(config('app.url') ?? '')), parseUrlHost(String(config('filesystems.disks.public.url') ?? ''))].filter(
            (host): host is string => typeof host === 'string' && host !== '',
        );
        return [...new Set([...ThemeCss.FONT_HOSTS, ...own.map((host) => host.toLowerCase())])];
    },

    /** Why this CSS can't be used, or null when it can. */
    problem(css: string): string | null {
        if (Buffer.byteLength(css, 'utf8') > ThemeCss.MAX_BYTES) return 'Themes can be up to 40 KB of CSS.';
        // mb_check_encoding: a JS string is only malformed with a lone surrogate.
        if (/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(css)) return 'The CSS isn’t valid UTF-8 text.';
        if (css.includes('<')) return 'Themes can’t contain “<”. Write it as \\3c in a content string.';

        const plain = ThemeCss.plain(css);

        const banned: [string, string][] = [
            ['expression(', 'Themes can’t use expression().'],
            ['javascript:', 'Themes can’t contain javascript: links.'],
            ['vbscript:', 'Themes can’t contain vbscript: links.'],
            ['-moz-binding', 'Themes can’t use -moz-binding.'],
            ['behavior:', 'Themes can’t use behavior.'],
        ];
        for (const [needle, why] of banned) {
            if (plain.includes(needle)) return why;
        }

        const outside = plain.replace(/"\s*data:[^"]*"/g, '""').replace(/'\s*data:[^']*'/g, '""').replace(/url\(\s*data:[^)]*\)/g, '""');

        for (const m of outside.matchAll(/url\(\s*['"]?\s*([a-z][a-z0-9+.-]*):/g)) {
            if (!['http', 'https'].includes(m[1])) return `Themes can’t load ${m[1]}: addresses. Use images on this panel or data: URLs.`;
        }

        for (const m of outside.matchAll(/\/\/\s*([a-z0-9.-]*)/g)) {
            const host = m[1];
            if (!ThemeCss.allowedHosts().includes(host.replace(/\.+$/, ''))) {
                const shown = host === '' ? 'another site' : host;
                return `Themes can’t load files from ${shown}. Upload images in Settings › Theme, or use data: URLs. Fonts can come from Google Fonts or Bunny Fonts.`;
            }
        }

        for (const [address, isImport] of ThemeCss.addresses(plain)) {
            const why = ThemeCss.addressProblem(address, isImport);
            if (why !== null) return why;
        }

        return null;
    },

    /** Everything in the CSS the browser would request: url(), src(), the strings in image-set() and @import targets. */
    addresses(plain: string): [string, boolean][] {
        const found: [string, boolean][] = [];
        for (const m of plain.matchAll(/@import\s+(?:url\(\s*)?(?:"([^"]*)"|'([^']*)'|([^\s);]+))/g)) {
            found.push([((m[1] ?? '') + (m[2] ?? '') + (m[3] ?? '')).trim(), true]);
        }
        for (const m of plain.matchAll(/(?<![a-z-])(?:url|src)\(\s*(['"]?)([\s\S]*?)\1\s*\)/g)) {
            found.push([m[2].trim(), false]);
        }
        for (const m of plain.matchAll(/(?:image-set|cross-fade|image)\(([^;}]*)/g)) {
            for (const s of m[1].matchAll(/"([^"]*)"|'([^']*)'/g)) {
                found.push([((s[1] ?? '') + (s[2] ?? '')).trim(), false]);
            }
        }
        return found;
    },

    /** Only fonts from the font services, images uploaded for themes and the panel's own images. */
    addressProblem(address: string, isImport: boolean): string | null {
        if (isImport) {
            return /^https:\/\/(fonts\.googleapis\.com|fonts\.bunny\.net)\/\S*$/.test(address) ? null : 'Themes can only @import font stylesheets from Google Fonts or Bunny Fonts.';
        }
        if (address === '' || address.startsWith('#') || address.startsWith('data:')) return null;

        const own = /^https?:\/\/([a-z0-9.-]+)(\/\S*)$/.exec(address);
        if (own !== null && ThemeCss.FONT_HOSTS.includes(own[1])) return null;
        const p = own !== null ? own[2] : address;
        if (/^\/(storage\/(workspace-themes|theme-shares)|images|build\/assets)\/[a-z0-9._/-]+$/.test(p) && !p.includes('..')) return null;

        return `Themes can only use images uploaded in Settings › Theme (url(/storage/…)), the panel’s own images, data: URLs, and fonts from Google Fonts or Bunny Fonts. “${strimwidth(address, 60, '…')}” isn’t one of those.`;
    },

    /** The CSS as the browser reads it: comments gone, escapes decoded, lower case. */
    plain(css: string): string {
        let out = css.replace(/\/\*[\s\S]*?(\*\/|$)/g, '');
        out = out.replace(/\\\r?\n/g, '');
        out = out.replace(/\\([0-9a-fA-F]{1,6})[ \t\r\n\f]?/g, (_m, hex: string) => {
            const code = Number.parseInt(hex, 16);
            return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : '';
        });
        out = out.replace(/\\([\s\S])/gu, '$1');
        return out.toLowerCase();
    },
};
