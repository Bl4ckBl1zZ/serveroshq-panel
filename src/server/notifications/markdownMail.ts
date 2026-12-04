/**
 * Laravel's markdown notification mail (`notifications::email`) as the app lays it out:
 * resources/views/vendor/notifications/email.blade.php for the content, the app's
 * vendor/mail/html components (button, subcopy, layout) inside <x-mail.frame>, and the
 * `serveros` theme (resources/views/mail/serveros.blade.php) inlined into style attributes the
 * way CssToInlineStyles does it. The text part is Laravel's text components (header, the
 * markdown source, subcopy, footer). Checked against Laravel's own output
 * (tests/fixtures/mail/notification_mail.json, port/oracle/probes/notification_mail.php):
 * the text matches byte for byte; the HTML has the same elements, text and styles (PHP's
 * DOMDocument re-serializes the document, so whitespace and entity spelling differ).
 */
import { Marked } from 'marked';
import { config } from '@/server/laravel/config';
import { now } from '@/server/laravel/clock';
import { __ } from '@/server/laravel/translator';
import { frame } from '@/server/mail/brandViews';
import type { MailMessage } from './MailMessage';

/** resources/views/mail/serveros.blade.php, the `serveros` markdown theme. */
export const SERVEROS_THEME = `.so-md h1 { margin: 0 0 24px; font-size: 32px; line-height: 38px; font-weight: 700; letter-spacing: -0.03em; color: #151515; }
.so-md h2 { margin: 28px 0 12px; font-size: 20px; line-height: 28px; font-weight: 700; color: #151515; }
.so-md h3 { margin: 24px 0 8px; font-size: 16px; line-height: 24px; font-weight: 700; color: #151515; }
.so-md p { margin: 0 0 16px; font-size: 16px; line-height: 26px; color: #3F3F3B; }
.so-md ul, .so-md ol { margin: 0 0 16px; padding-left: 22px; }
.so-md li { margin: 0 0 6px; font-size: 16px; line-height: 26px; color: #3F3F3B; }
.so-md a { color: #1621D1; text-decoration: underline; }
.so-md strong { color: #151515; font-weight: 600; }
.so-md code { font-family: 'JetBrains Mono', SFMono-Regular, Menlo, Consolas, monospace; font-size: 13px; background-color: #F4F4F2; color: #151515; padding: 2px 5px; }
.so-md pre { margin: 0 0 16px; padding: 14px 16px; background-color: #F4F4F2; white-space: pre-wrap; word-break: break-all; }
.so-table table { width: 100%; margin: 0 0 16px; border-collapse: collapse; }
.so-table th { padding: 8px 0; border-bottom: 1px solid #E6E6E1; font-size: 13px; text-align: left; color: #8A8A84; }
.so-table td { padding: 8px 0; border-bottom: 1px solid #E6E6E1; font-size: 15px; color: #151515; }
.so-sub p { margin: 0; font-size: 13px; line-height: 20px; color: #8A8A84; }
.so-sub a { color: #62625D; text-decoration: underline; }
.break-all { word-break: break-all; }
`;

/** Blade's {{ }}: htmlspecialchars with ENT_QUOTES (double encoding on). */
function e(value: unknown): string {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

/** html_entity_decode(..., ENT_QUOTES) for what Blade escaped. */
function decode(value: string): string {
    return value
        .replace(/&#0?39;/g, "'")
        .replace(/&quot;/g, '"')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&amp;/g, '&');
}

const markdown = new Marked({ gfm: true, breaks: false });

/** Illuminate\Mail\Markdown::parse (CommonMark with GFM tables; HTML passes through). */
function parse(text: string): string {
    return markdown.parse(text, { async: false }) as string;
}

function salutationHtml(m: MailMessage, appName: string): string {
    return m.salutationValue ? e(m.salutationValue) : `${__('Regards,')}<br>\n${e(appName)}`;
}

/** The markdown email.blade.php produces; `button` is the button component's output. */
function source(m: MailMessage, button: (text: string, url: string) => string, salutation: string): string {
    const appName = String(config('app.name') ?? '');
    const parts = [`# ${e(m.subjectValue ?? appName)}`];
    if (m.greetingValue) parts.push(e(m.greetingValue));
    for (const line of m.introLines) parts.push(e(line));
    if (m.actionText !== null) parts.push(button(e(m.actionText), e(m.actionUrl ?? '')));
    for (const line of m.outroLines) parts.push(e(line));
    parts.push(salutation);
    return parts.join('\n\n');
}

function subcopySource(m: MailMessage): string | null {
    if (m.actionText === null) return null;
    const lead = __("If the \":actionText\" button doesn't work, copy this link into your browser:", { actionText: m.actionText });
    return `${lead} <span class="break-all">[${e(m.displayableActionUrl ?? '')}](${e(m.actionUrl ?? '')})</span>`;
}

/** The HTML part. */
export function renderMarkdownMailHtml(m: MailMessage): string {
    const appName = String(config('app.name') ?? '');
    const button = (text: string, url: string) =>
        `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="width:auto; margin:8px 0 24px;"><tr><td bgcolor="#1F3BDB" style="background-color:#1F3BDB; background-image:linear-gradient(180deg,#3D5EF0 0%,#1621D1 100%); border-radius:8px; padding:12px 20px;"><a href="${url}" style="display:inline-block; font-size:15px; line-height:20px; font-weight:600; color:#FFFFFF; text-decoration:none;">${text}</a></td></tr></table>`;
    const body = parse(source(m, button, salutationHtml(m, appName)));
    const subcopy = subcopySource(m);
    const sub =
        subcopy === null
            ? ''
            : `<div class="so-sub" style="margin-top:24px; padding-top:16px; border-top:1px solid #ECECE8; font-size:13px; line-height:20px; color:#8A8A84; word-break:break-all;">\n${parse(subcopy)}\n</div>`;
    const html = frame({ title: appName }, `<div class="so-md" style="padding-top:30px;">\n${body}\n</div>\n${sub}`);
    return inlineCss(html, SERVEROS_THEME);
}

/** The text part (Laravel's text mail components). */
export function renderMarkdownMailText(m: MailMessage): string {
    const appName = String(config('app.name') ?? '');
    const appUrl = String(config('app.url') ?? '');
    const salutation = m.salutationValue ? e(m.salutationValue) : `${__('Regards,')}\n${e(appName)}`;
    const strip = (s: string) => s.replace(/<[^>]*>/g, '');
    let text = `${appName}: ${appUrl}\n\n${strip(source(m, (t, u) => `${t}: ${u}`, salutation))}`;
    const subcopy = subcopySource(m);
    if (subcopy !== null) text += `\n\n${strip(subcopy)}`;
    text += `\n\n© ${now().year} ${appName}. ${__('All rights reserved.')}\n`;
    return decode(text.replace(/[\r\n]{2,}/g, '\n\n'));
}

// ----------------------------------------------------------------------------
// CssToInlineStyles, for the simple selectors mail themes use
// ----------------------------------------------------------------------------

interface Rule {
    /** Compound selectors, outermost first: each a tag (or null), classes, and :root. */
    parts: { tag: string | null; classes: string[]; root: boolean }[];
    specificity: number;
    order: number;
    properties: [string, string][];
}

function parseProperties(block: string): [string, string][] {
    return block
        .split(';')
        .map((d) => d.trim())
        .filter(Boolean)
        .map((d) => {
            const i = d.indexOf(':');
            return [d.slice(0, i).trim().toLowerCase(), d.slice(i + 1).trim()] as [string, string];
        })
        .filter(([name, value]) => name !== '' && value !== '');
}

/** Rules outside @media blocks (those stay in the <style> tag, as CssToInlineStyles leaves them). */
function parseCss(css: string, startOrder = 0): Rule[] {
    const rules: Rule[] = [];
    let order = startOrder;
    const flat = css.replace(/\/\*[\s\S]*?\*\//g, '');
    let buf = '';
    let i = 0;
    while (i < flat.length) {
        const c = flat[i];
        if (c === '@') {
            // Skip an at-rule block entirely.
            const open = flat.indexOf('{', i);
            let d = 0;
            let j = open;
            for (; j < flat.length; j++) {
                if (flat[j] === '{') d++;
                else if (flat[j] === '}' && --d === 0) break;
            }
            i = j + 1;
            buf = '';
            continue;
        }
        if (c === '{') {
            const close = flat.indexOf('}', i);
            const selectors = buf.trim();
            const props = parseProperties(flat.slice(i + 1, close));
            for (const selector of selectors.split(',').map((s) => s.trim()).filter(Boolean)) {
                const parts = selector.split(/\s+/).map((compound) => {
                    const root = compound.includes(':root');
                    const tag = /^[a-z][a-z0-9]*/i.exec(compound)?.[0]?.toLowerCase() ?? null;
                    const classes = [...compound.matchAll(/\.([\w-]+)/g)].map((m) => m[1]);
                    return { tag, classes, root };
                });
                const specificity = parts.reduce((n, p) => n + p.classes.length * 10 + (p.root ? 10 : 0) + (p.tag ? 1 : 0), 0);
                rules.push({ parts, specificity, order: order++, properties: props });
            }
            i = close + 1;
            buf = '';
            continue;
        }
        buf += c;
        i++;
    }
    return rules;
}

interface Open {
    tag: string;
    classes: string[];
}

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);

function matchesCompound(part: Rule['parts'][number], el: Open, isRoot: boolean): boolean {
    if (part.root && !isRoot) return false;
    if (part.tag && part.tag !== el.tag) return false;
    return part.classes.every((c) => el.classes.includes(c));
}

function matches(rule: Rule, el: Open, ancestors: Open[]): boolean {
    const parts = rule.parts;
    if (!matchesCompound(parts[parts.length - 1], el, el.tag === 'html')) return false;
    let a = ancestors.length - 1;
    for (let p = parts.length - 2; p >= 0; p--) {
        while (a >= 0 && !matchesCompound(parts[p], ancestors[a], ancestors[a].tag === 'html')) a--;
        if (a < 0) return false;
        a--;
    }
    return true;
}

/**
 * Inline `css` plus the document's own <style> rules into style attributes: properties from the
 * rules (lowest specificity first) that the element's own style doesn't set, then its own.
 */
export function inlineCss(html: string, css: string): string {
    const own = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => m[1]).join('\n');
    const rules = [...parseCss(own), ...parseCss(css, 10_000)].sort((a, b) => a.specificity - b.specificity || a.order - b.order);
    const stack: Open[] = [];
    return html.replace(/<(\/?)([a-zA-Z][a-zA-Z0-9]*)((?:\s+[^\s=>/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*(\/?)>/g, (whole, closing: string, name: string, attrs: string, selfClosing: string) => {
        const tag = name.toLowerCase();
        if (closing) {
            const at = stack.map((o) => o.tag).lastIndexOf(tag);
            if (at !== -1) stack.length = at;
            return whole;
        }
        const classes = (/\sclass\s*=\s*"([^"]*)"/i.exec(attrs)?.[1] ?? '').split(/\s+/).filter(Boolean);
        const el: Open = { tag, classes };
        const applied = new Map<string, string>();
        for (const rule of rules) if (matches(rule, el, stack)) for (const [k, v] of rule.properties) applied.set(k, v);
        if (!VOID.has(tag)) stack.push(el);
        if (applied.size === 0) return whole;
        const styleMatch = /\sstyle\s*=\s*"([^"]*)"/i.exec(attrs);
        const inline = parseProperties(styleMatch?.[1] ?? '');
        const names = new Set(inline.map(([k]) => k));
        const merged = [...[...applied].filter(([k]) => !names.has(k)), ...inline].map(([k, v]) => `${k}: ${v};`).join(' ');
        const rest = styleMatch ? attrs.replace(styleMatch[0], '') : attrs;
        return `<${name}${rest} style="${merged}"${selfClosing ? ' /' : ''}>`;
    });
}
