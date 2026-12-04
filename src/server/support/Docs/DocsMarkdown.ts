/**
 * App\Support\Docs\DocsMarkdown: docs and blog Markdown to HTML (GitHub-flavoured; raw HTML
 * stripped; unsafe links emptied; h2/h3 get ids; videos written like images play; our own
 * images get a version from their contents so a retaken screenshot is never served from a cache).
 * PHP renders with league/commonmark; this renders with marked, configured the same way.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import { Marked, type Tokens } from 'marked';
import { publicPath } from '@/server/laravel/paths';
import { DocsVideoRenderer, escapeAttribute, isLinkPotentiallyUnsafe } from './DocsVideoRenderer';

const versions = new Map<string, string | null>();
let converter: Marked | null = null;

function escapeText(value: string): string {
    return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** League\CommonMark SlugNormalizer. */
function slug(text: string): string {
    return text
        .trim()
        .toLowerCase()
        .replace(/\s+/gu, '-')
        .replace(/[^\p{L}\p{Nd}\p{Nl}\p{M}-]+/gu, '')
        .slice(0, 255);
}

function plain(tokens: Tokens.Generic[] | undefined): string {
    return (tokens ?? []).map((t) => ('tokens' in t && t.tokens ? plain(t.tokens as Tokens.Generic[]) : t.type === 'text' || t.type === 'escape' || t.type === 'codespan' ? String(t.text ?? '') : '')).join('');
}

function make(): Marked {
    const marked = new Marked({ gfm: true, async: false });
    let seen = new Map<string, number>();
    marked.use({
        hooks: {
            preprocess(markdown: string) {
                seen = new Map();
                return markdown;
            },
        },
        walkTokens(token) {
            if (token.type === 'image') (token as Tokens.Image).href = DocsMarkdown.versioned((token as Tokens.Image).href);
        },
        renderer: {
            html() {
                return '';
            },
            heading({ tokens, depth }: Tokens.Heading) {
                const inner = this.parser.parseInline(tokens);
                if (depth < 2 || depth > 3) return `<h${depth}>${inner}</h${depth}>\n`;
                let id = slug(plain(tokens as Tokens.Generic[]));
                const count = seen.get(id) ?? 0;
                seen.set(id, count + 1);
                if (count > 0) id = `${id}-${count}`;
                return `<h${depth} id="${escapeAttribute(id)}">${inner}</h${depth}>\n`;
            },
            link({ href, title, tokens }: Tokens.Link) {
                const inner = this.parser.parseInline(tokens);
                const safe = isLinkPotentiallyUnsafe(href) ? '' : href;
                return `<a href="${escapeAttribute(safe)}"${title ? ` title="${escapeAttribute(title)}"` : ''}>${inner}</a>`;
            },
            image({ href, title, text, tokens }: Tokens.Image) {
                const label = tokens ? plain(tokens as Tokens.Generic[]) : text;
                const video = DocsVideoRenderer.render(href, label, title ?? null);
                if (video !== null) return video;
                const src = isLinkPotentiallyUnsafe(href) ? '' : href;
                return `<img src="${escapeAttribute(src)}" alt="${escapeText(label)}"${title ? ` title="${escapeAttribute(title)}"` : ''} />`;
            },
        },
    });
    return marked;
}

export const DocsMarkdown = {
    render(markdown: string): string {
        converter ??= make();
        return converter.parse(markdown, { async: false }) as string;
    },

    versioned(url: string): string {
        if (!url.startsWith('/') || url.startsWith('//') || url.includes('?') || url.includes('..')) return url;

        if (!versions.has(url)) {
            const file = publicPath(url.replace(/^\/+/, ''));
            let hash: string | null = null;
            try {
                if (fs.statSync(file).isFile()) hash = crypto.createHash('md5').update(fs.readFileSync(file)).digest('hex').slice(0, 8);
            } catch {
                hash = null;
            }
            versions.set(url, hash);
        }

        const version = versions.get(url) ?? null;
        return version === null ? url : `${url}?v=${version}`;
    },
};
