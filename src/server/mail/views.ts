/**
 * Mail views: the Blade templates mail renders, by name.
 *
 *   MailViews.register('mail.example', (data) => html);
 *   MailViews.render('mail.brand-text', data);
 *
 * Ported: `mail.brand-text` and `mail.advisory-text` (here), `mail.brand` and
 * `mail.advisory` with the components/mail frame (brandViews.ts). NOT ported: Laravel's
 * `notifications::email` markdown layout with the `serveros` theme, which MailMessage
 * renders with its own plain layout (port/stubs/background.md). An HTML view name that
 * isn't registered renders `fallbackHtml`, a plain layout of the same data.
 */
import { advisoryHtml, brandHtml } from './brandViews';

export type ViewRenderer = (data: Record<string, unknown>) => string;

const views = new Map<string, ViewRenderer>();

export function escapeHtml(value: unknown): string {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

const filled = (v: unknown) => v !== null && v !== undefined && !(typeof v === 'string' && v.trim() === '') && !(Array.isArray(v) && v.length === 0);

type Row = { name: string; value?: string | null };
type Section = { title?: string | null; rows: Row[]; more?: string | null };
type Link = { label: string; url: string } | null;

/** resources/views/mail/brand-text.blade.php */
export function brandText(d: Record<string, unknown>): string {
    let out = `${String(d.heading ?? '')}\n\n`;
    for (const p of (d.paragraphs as string[]) ?? []) out += `${p}\n\n`;
    for (const section of (d.sections as Section[]) ?? []) {
        if (section.title) out += `${section.title}\n`;
        for (const row of section.rows ?? []) out += `- ${row.name}${filled(row.value ?? null) ? `: ${row.value}` : ''}\n`;
        if (section.more) out += `- ${section.more}\n`;
        out += '\n';
    }
    for (const p of (d.after as string[]) ?? []) out += `${p}\n\n`;
    const button = d.button as Link;
    if (button) out += `${button.label}: ${button.url}\n\n`;
    const link = (d.link as Link) ?? null;
    if (link) out += `${link.label}: ${link.url}\n\n`;
    if (d.note) out += `${String(d.note)}\n\n`;
    if (d.signature) out += `${String(d.signature)}\n\n`;
    for (const line of (d.footer as string[]) ?? []) out += `${line}\n`;
    const unsubscribe = d.unsubscribe as Link | undefined;
    if (unsubscribe) out += `${unsubscribe.label}: ${unsubscribe.url}\n`;
    return out;
}

/** resources/views/mail/advisory-text.blade.php */
export function advisoryText(d: Record<string, unknown>): string {
    let out = `${String(d.greeting ?? '')}\n\n`;
    for (const block of (d.blocks as unknown[][]) ?? []) {
        switch (block[0]) {
            case 'h':
                out += `\n${String(block[1]).toUpperCase()}\n\n`;
                break;
            case 'list':
                for (const item of block[1] as string[]) out += `- ${item}\n`;
                out += '\n';
                break;
            case 'rows':
                for (const row of block[1] as string[][]) out += `- ${row[0]}: ${row[1]}\n`;
                out += '\n';
                break;
            case 'button':
                out += `${String(block[1])}: ${String(block[2])}\n\n`;
                break;
            default:
                out += `${String(block[1])}\n\n`;
        }
    }
    out += `${String(d.signature ?? '')}\n\n`;
    for (const line of (d.footer as string[]) ?? []) out += `${line}\n`;
    const unsubscribe = d.unsubscribe as Link | undefined;
    if (unsubscribe) out += `${unsubscribe.label}: ${unsubscribe.url}\n`;
    return out;
}

/** A plain HTML layout of brand/advisory data (stands in for the unported Blade HTML views). */
export function fallbackHtml(d: Record<string, unknown>): string {
    const parts: string[] = [];
    const p = (text: unknown) => parts.push(`<p>${escapeHtml(text)}</p>`);
    if (d.brand) parts.push(`<p><strong>${escapeHtml(d.brand)}</strong></p>`);
    if (d.heading) parts.push(`<h1>${escapeHtml(d.heading)}</h1>`);
    if (d.greeting && !d.heading) p(d.greeting);
    for (const para of (d.paragraphs as string[]) ?? []) p(para);
    for (const section of (d.sections as Section[]) ?? []) {
        if (section.title) parts.push(`<h2>${escapeHtml(section.title)}</h2>`);
        parts.push(`<ul>${(section.rows ?? []).map((r) => `<li>${escapeHtml(r.name)}${filled(r.value ?? null) ? `: ${escapeHtml(r.value)}` : ''}</li>`).join('')}${section.more ? `<li>${escapeHtml(section.more)}</li>` : ''}</ul>`);
    }
    for (const block of (d.blocks as unknown[][]) ?? []) {
        if (block[0] === 'h') parts.push(`<h2>${escapeHtml(block[1])}</h2>`);
        else if (block[0] === 'list') parts.push(`<ul>${(block[1] as string[]).map((i) => `<li>${escapeHtml(i)}</li>`).join('')}</ul>`);
        else if (block[0] === 'rows') parts.push(`<ul>${(block[1] as string[][]).map((r) => `<li>${escapeHtml(r[0])}: ${escapeHtml(r[1])}</li>`).join('')}</ul>`);
        else if (block[0] === 'button') parts.push(`<p><a href="${escapeHtml(block[2])}">${escapeHtml(block[1])}</a></p>`);
        else if (block[0] === 'strong') parts.push(`<p><strong>${escapeHtml(block[1])}</strong></p>`);
        else p(block[1]);
    }
    for (const para of (d.after as string[]) ?? []) p(para);
    const button = d.button as Link;
    if (button) parts.push(`<p><a href="${escapeHtml(button.url)}">${escapeHtml(button.label)}</a></p>`);
    const link = (d.link as Link) ?? null;
    if (link) parts.push(`<p><a href="${escapeHtml(link.url)}">${escapeHtml(link.label)}</a></p>`);
    if (d.note) p(d.note);
    if (d.signature) p(d.signature);
    for (const line of (d.footer as string[]) ?? []) parts.push(`<p style="color:#8A8A84;font-size:13px">${escapeHtml(line)}</p>`);
    const unsubscribe = d.unsubscribe as Link | undefined;
    if (unsubscribe) parts.push(`<p style="font-size:13px"><a href="${escapeHtml(unsubscribe.url)}">${escapeHtml(unsubscribe.label)}</a></p>`);
    return `<!doctype html><html><body style="font-family:sans-serif;font-size:16px;line-height:26px;color:#3F3F3B">${parts.join('\n')}</body></html>`;
}

views.set('mail.brand-text', brandText);
views.set('mail.advisory-text', advisoryText);
views.set('mail.brand', brandHtml);
views.set('mail.advisory', advisoryHtml);

export const MailViews = {
    register(name: string, renderer: ViewRenderer): void {
        views.set(name, renderer);
    },
    has(name: string): boolean {
        return views.has(name);
    },
    /** Render a view; HTML views that aren't ported fall back to fallbackHtml. */
    render(name: string, data: Record<string, unknown>): string {
        const view = views.get(name);
        if (view) return view(data);
        if (name.endsWith('-text')) throw new Error(`Mail view [${name}] is not ported.`);
        return fallbackHtml(data);
    },
};
