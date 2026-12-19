import { Str } from '@/server/laravel/str';

/** GitHub release notes are Markdown. The dialog only shows a short plain-text excerpt. */
export function releaseExcerpt(markdown: string): string {
    const text = markdown.slice(0, 4000)
        .replace(/<(script|style)\b.*?(?:<\/\1\s*>|$)/gis, '')
        .replace(/<[^>]*>|```.*?(?:```|$)/gs, '')
        .replace(/(!?)\[([^\]]*)\]\((?:[^()]|\([^)]*\))*\)/g, (_, image, label) => image ? '' : label)
        .replace(/https?:\/\/\S+/g, '');
    const lines: string[] = [];
    for (const raw of text.split(/\r?\n/)) {
        const line = raw.replace(/^\s*(?:[-*+]\s+|\d+\.\s+|>\s*)/, '')
            .replace(/,?\s+by\s+@[\w-]+(?:\s*(?:,|and)\s*@[\w-]+)*(?:\s+in)?\s*$/, '')
            .replace(/[*`<>]+/g, '').trim().replace(/[.;:, ]+$/, '');
        if (/^#+\s*(?:upgrading|new contributors)\b/i.test(line)) break;
        if (line && !/^(?:#|full changelog\b)/i.test(line)) lines.push(line);
    }
    return lines.length ? Str.limit(lines.join('. ') + '.', 239, '…') : '';
}
