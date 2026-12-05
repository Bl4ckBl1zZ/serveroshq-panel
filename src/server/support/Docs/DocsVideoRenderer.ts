/**
 * App\Support\Docs\DocsVideoRenderer: plays a video written like an image,
 * ![What it shows](/storage/blog/clip.mp4). Anything that isn't a video file falls through
 * to the normal image renderer (render() answers null).
 */
export const DocsVideoRenderer = {
    EXTENSIONS: ['mp4', 'webm', 'mov', 'm4v'] as readonly string[],

    isVideo(url: string): boolean {
        const path = urlPath(url);
        const base = path.slice(path.lastIndexOf('/') + 1);
        const dot = base.lastIndexOf('.');
        const extension = dot === -1 ? '' : base.slice(dot + 1).toLowerCase();
        return DocsVideoRenderer.EXTENSIONS.includes(extension);
    },

    /** The <video> for an image node, or null to render it as an image. `label` is the alt text's plain text. */
    render(url: string, label: string, title: string | null): string | null {
        if (!DocsVideoRenderer.isVideo(url) || isLinkPotentiallyUnsafe(url)) return null;

        const attrs: [string, string | true][] = [
            ['src', url],
            ['controls', true],
            ['playsinline', true],
            ['preload', 'metadata'],
        ];
        if (label.trim() !== '') attrs.push(['aria-label', label.trim()]);
        if (title !== null && title !== '') attrs.push(['title', title]);

        return `<video${attrs.map(([name, value]) => (value === true ? ` ${name}` : ` ${name}="${escapeAttribute(value)}"`)).join('')}></video>`;
    },
};

/**
 * League\CommonMark RegexHelper::isLinkPotentiallyUnsafe, on the URL as a browser reads it:
 * leading spaces and control characters dropped, tabs and line breaks removed anywhere.
 */
export function isLinkPotentiallyUnsafe(url: string): boolean {
    const read = url.replace(/^[\x00-\x20]+/, '').replace(/[\t\n\r]/g, '');

    return /^(?:javascript|vbscript|file|data):/i.test(read) && !/^data:image\/(?:png|gif|jpeg|webp)/i.test(read);
}

/** League\CommonMark Xml::escape for attribute values. */
export function escapeAttribute(value: string): string {
    return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** parse_url($url, PHP_URL_PATH). */
function urlPath(url: string): string {
    let rest = url.replace(/#.*$/s, '').replace(/\?.*$/s, '');
    const scheme = /^[a-z][a-z0-9+.-]*:/i.exec(rest);
    if (scheme) rest = rest.slice(scheme[0].length);
    if (rest.startsWith('//')) {
        const slash = rest.indexOf('/', 2);
        rest = slash === -1 ? '' : rest.slice(slash);
    }
    return rest;
}
