/**
 * The status page parts of app.blade.php's <head>: for `status/Show`, the link preview tags
 * (description, Open Graph, Twitter, the Discord component embed) when the page is public,
 * and the page's own favicon when it has one. The HTML shell in http/inertia.ts adds these.
 */
type Bag = Record<string, unknown>;

/** Blade's {{ }}: htmlspecialchars with ENT_QUOTES. */
const e = (value: unknown) =>
    String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');

const filled = (v: unknown) => v !== null && v !== undefined && v !== '' && v !== false && !(Array.isArray(v) && v.length === 0);

export function statusHead(page: { component: string; props: Bag }, currentUrl: string): string {
    if (page.component !== 'status/Show') return '';
    const tags: string[] = [];
    const meta = page.props.meta as Bag | null | undefined;
    if (filled(meta)) {
        const m = meta as Bag;
        tags.push(
            `<meta name="description" content="${e(m.description)}">`,
            `<link rel="canonical" href="${e(currentUrl)}">`,
            '<meta property="og:type" content="website">',
            '<meta property="og:site_name" content="ServerOS">',
            `<meta name="theme-color" content="${e(m.color)}">`,
            `<meta property="og:url" content="${e(currentUrl)}">`,
            `<meta property="og:title" content="${e(m.title)}">`,
            `<meta property="og:description" content="${e(m.description)}">`,
            `<meta property="og:image" content="${e(m.image)}">`,
            '<meta property="og:image:width" content="1200">',
            '<meta property="og:image:height" content="630">',
            `<meta property="og:image:alt" content="${e(m.image_alt)}">`,
            '<meta name="twitter:card" content="summary_large_image">',
            `<meta name="twitter:title" content="${e(m.title)}">`,
            `<meta name="twitter:description" content="${e(m.description)}">`,
            `<meta name="twitter:image" content="${e(m.image)}">`,
        );
        // Raw output is safe only because it's encoded with < > & escaped (StatusDiscordEmbed::encode).
        if (filled(m.discord)) tags.push(`<script id="discord:component-embed" type="application/json">${String(m.discord)}</script>`);
    }
    if (filled(page.props.favicon)) {
        tags.push(`<link rel="icon" href="${e(page.props.favicon)}">`, `<link rel="apple-touch-icon" href="${e(page.props.favicon)}">`);
    }

    return tags.join('\n');
}
