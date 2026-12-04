/**
 * app.blade.php's `@foreach (Extensions::headTags($page))`: a package's raw head tags
 * (meta, link, script, style...) as elements, since React can't put raw HTML in <head>.
 */
import { createElement, Fragment, type ReactNode } from 'react';

const VOID = new Set(['meta', 'link', 'base']);
const RENAME: Record<string, string> = {
    class: 'className',
    charset: 'charSet',
    'http-equiv': 'httpEquiv',
    crossorigin: 'crossOrigin',
    referrerpolicy: 'referrerPolicy',
    nomodule: 'noModule',
    fetchpriority: 'fetchPriority',
    hreflang: 'hrefLang',
};

function attributes(source: string): Record<string, string | boolean> {
    const props: Record<string, string | boolean> = {};
    for (const m of source.matchAll(/([^\s=/"'>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) {
        const name = m[1].toLowerCase();
        const value = m[2] ?? m[3] ?? m[4];
        props[RENAME[name] ?? name] = value === undefined ? true : value.replace(/&quot;/g, '"').replace(/&#039;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
    }
    return props;
}

/** Elements for raw head HTML: one per top-level tag, with script/style/title bodies kept as is. */
export function headTagElements(html: string): ReactNode[] {
    const out: ReactNode[] = [];
    const tag = /<([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[^>]*?)?)\s*(\/?)>/g;
    let m: RegExpExecArray | null;
    while ((m = tag.exec(html)) !== null) {
        const name = m[1].toLowerCase();
        const props: Record<string, unknown> = { ...attributes(m[2] ?? ''), key: out.length };
        if (VOID.has(name) || m[3] === '/') {
            out.push(createElement(name, props));
            continue;
        }
        const close = html.toLowerCase().indexOf(`</${name}>`, tag.lastIndex);
        const body = close === -1 ? '' : html.slice(tag.lastIndex, close);
        if (close !== -1) tag.lastIndex = close + name.length + 3;
        if (body !== '') props.dangerouslySetInnerHTML = { __html: body };
        out.push(createElement(name, props));
    }
    return out;
}

export function HeadTags({ tags }: { tags: string[] }) {
    if (tags.length === 0) return null;
    return createElement(Fragment, null, ...tags.flatMap((html) => headTagElements(html)));
}
