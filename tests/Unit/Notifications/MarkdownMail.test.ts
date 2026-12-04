/**
 * notifications::email against Laravel's own output (tests/fixtures/mail/notification_mail.json,
 * from port/oracle/probes/notification_mail.php): the text part byte for byte; the HTML part's
 * elements, text and inlined theme styles (PHP's DOMDocument re-serializes the document, so the
 * comparison normalizes whitespace and entity spelling).
 */
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { setConfig } from '@/server/laravel/config';
import { travelTo } from '@/server/laravel/clock';
import { MailMessage } from '@/server/notifications';
import { inlineCss, renderMarkdownMailHtml, renderMarkdownMailText } from '@/server/notifications/markdownMail';

interface Case {
    data: { subject: string | null; greeting: string | null; salutation: string | null; introLines: string[]; outroLines: string[]; actionText: string | null; actionUrl: string | null };
    html: string;
    text: string;
}

const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, '../../fixtures/mail/notification_mail.json'), 'utf8')) as Record<'full' | 'plain', Case>;

function build(c: Case): MailMessage {
    const m = new MailMessage();
    if (c.data.subject) m.subject(c.data.subject);
    if (c.data.greeting) m.greeting(c.data.greeting);
    for (const line of c.data.introLines) m.line(line);
    if (c.data.actionText) m.action(c.data.actionText, c.data.actionUrl ?? '');
    for (const line of c.data.outroLines) m.line(line);
    if (c.data.salutation) m.salutation(c.data.salutation);
    return m;
}

/** The document as a comparable string: entities decoded, whitespace between tags dropped. */
function normalize(html: string): string {
    return html
        .replace(/&quot;/g, '"')
        .replace(/&#0?39;/g, "'")
        .replace(/>\s+</g, '><')
        .replace(/\s+/g, ' ')
        .trim();
}

/** The part of the document Laravel's markdown produced: from the content div to its subcopy's end. */
function content(html: string): string {
    const n = normalize(html);
    const start = n.indexOf('<div class="so-md"');
    const end = n.indexOf('</div>', n.indexOf('<div class="so-sub"') === -1 ? start : n.indexOf('<div class="so-sub"')) + '</div>'.length;
    return n.slice(start, end);
}

describe('notifications::email', () => {
    beforeEach(() => {
        setConfig({ 'app.name': 'ServerOS', 'app.url': 'https://serveros.test' });
        travelTo(new Date('2026-06-01T12:00:00Z'));
    });

    for (const name of ['full', 'plain'] as const) {
        it(`renders the ${name} message's text as Laravel does`, () => {
            expect(renderMarkdownMailText(build(fixture[name]))).toBe(fixture[name].text);
        });

        it(`renders the ${name} message's markdown and theme styles as Laravel does`, () => {
            const html = renderMarkdownMailHtml(build(fixture[name]));
            expect(content(html)).toBe(content(fixture[name].html));
            expect(html).toContain('<html lang="en" style="color-scheme: light; supported-color-schemes: light;">');
        });
    }

    it('uses the theme on a message sent through the mail channel', () => {
        const { html, text } = build(fixture.full).renderBodies();
        expect(html).toContain('<h1 style="margin: 0 0 24px;');
        expect(text).toBe(fixture.full.text);
    });

    it('inlines rules under the element own style and leaves unmatched elements alone', () => {
        const out = inlineCss('<div class="x"><p style="color:red">a</p><p>b</p><span>c</span></div>', '.x p { color: blue; margin: 0; }');
        expect(out).toBe('<div class="x"><p style="margin: 0; color: red;">a</p><p style="color: blue; margin: 0;">b</p><span>c</span></div>');
    });
});
