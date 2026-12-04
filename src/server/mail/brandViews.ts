/**
 * The branded HTML mail views, ported from Blade:
 *
 *   resources/views/mail/brand.blade.php      -> brandHtml(data)     ('mail.brand')
 *   resources/views/mail/advisory.blade.php   -> advisoryHtml(data)  ('mail.advisory')
 *   resources/views/components/mail/*.blade.php (frame, heading, text, block, button, code)
 *
 *   MailViews.render('mail.brand', BrandMail.data({ image: 'verify', heading: '...' }));
 *
 * views.ts registers both with MailViews. Markup, inline
 * styles and colours are the Blade output's; whitespace between tags differs. `{{ }}` is
 * escapeHtml (htmlspecialchars, ENT_QUOTES), `nl2br(e(...), false)` is nl2br(escapeHtml(...)).
 * App\Support\Brand (company / signOff / address / website) is read inline from
 * config('serveros.brand.*') below, as in the PHP class.
 */
import { config } from '@/server/laravel/config';
import { now } from '@/server/laravel/clock';
import { url } from '@/server/http/router';

type Data = Record<string, unknown>;
type Link = { label: string; url: string };

const MONO = "'JetBrains Mono',SFMono-Regular,Menlo,Consolas,monospace";
const FONT = "'Mona Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif";
const GREY = '#8A8A84';

/** Blade's {{ }}: htmlspecialchars with ENT_QUOTES. */
function e(value: unknown): string {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

const filled = (v: unknown) => v !== null && v !== undefined && !(typeof v === 'string' && v.trim() === '') && !(Array.isArray(v) && v.length === 0);
const empty = (v: unknown) => !v || (Array.isArray(v) && v.length === 0) || v === '0';
const nl2br = (html: string) => html.replace(/(\r\n|\n\r|\n|\r)/g, '<br>$1');
const asset = (path: string) => url(path);

/** App\Support\Brand, the parts the frame reads. */
const Brand = {
    filled(key: string): string | null {
        const value = config(`serveros.brand.${key}`);
        return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
    },
    signOff(): string {
        return Brand.filled('company') ?? String(config('app.name') ?? '');
    },
    address(): string | null {
        return Brand.filled('address');
    },
    website(): string {
        const appUrl = String(config('app.url') ?? '');
        let host = '';
        try {
            host = new URL(appUrl).host;
        } catch {
            host = '';
        }
        return Brand.filled('website') ?? (host || appUrl);
    },
};

// ------------------------------------------------------------------ components/mail

/** <x-mail.heading>. */
function heading(slot: string): string {
    return `<h1 class="so-h" style="margin:30px 0 24px; font-size:32px; line-height:38px; font-weight:700; letter-spacing:-0.03em; color:#151515;">${slot}</h1>`;
}

/** <x-mail.text lead muted small gap>. */
function text(slot: string, opts: { lead?: boolean; muted?: boolean; small?: boolean; gap?: number | string } = {}): string {
    const [size, height] = opts.lead ? [19, 29] : opts.small ? [14, 22] : [16, 26];
    const color = opts.muted ? '#62625D' : opts.lead ? '#151515' : '#3F3F3B';
    return `<p style="margin:0 0 ${opts.gap ?? 16}px; font-size:${size}px; line-height:${height}px; color:${color};">${slot}</p>`;
}

/** <x-mail.block padding>. */
function block(slot: string, padding = '6px 22px'): string {
    return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#F4F4F2" style="background-color:#F4F4F2; margin:8px 0 24px;">
    <tr>
        <td style="padding:${padding};">${slot}</td>
    </tr>
</table>`;
}

/** <x-mail.button :url>. */
function button(href: string, slot: string): string {
    return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 24px;">
    <tr>
        <td bgcolor="#1F3BDB" style="background-color:#1F3BDB; background-image:linear-gradient(180deg,#3D5EF0 0%,#1621D1 100%); border-radius:8px; padding:12px 20px;">
            <a href="${e(href)}" style="display:inline-block; font-size:15px; line-height:20px; font-weight:600; color:#FFFFFF; text-decoration:none;">${slot}</a>
        </td>
    </tr>
</table>`;
}

/** <x-mail.code>. */
export function code(slot: string): string {
    return block(
        `<p style="margin:0; text-align:center; font-family:'JetBrains Mono',SFMono-Regular,Menlo,Consolas,monospace; font-size:32px; line-height:36px; font-weight:600; letter-spacing:0.12em; color:#151515;">${slot}</p>`,
        '36px 10px',
    );
}

interface FrameProps {
    title?: string | null;
    preview?: string | null;
    brand?: string | null;
    footer?: string[] | string | null;
    unsubscribe?: Link | null;
}

/** <x-mail.frame>. */
export function frame(props: FrameProps, slot: string): string {
    const title = props.title ?? String(config('app.name') ?? '');
    const brand = props.brand ?? null;
    const socials = brand ? [] : ((config('serveros.mail_socials') as [string, string, string][] | null) || []);
    const links = brand ? [] : ((config('serveros.mail_links') as [string, string][] | null) || [[Brand.website(), String(config('app.url') ?? '')]]);
    const company = Brand.signOff();
    const address = Brand.address();
    const appName = e(config('app.name'));
    const footer = props.footer === null || props.footer === undefined ? [] : Array.isArray(props.footer) ? props.footer : [props.footer];

    const out: string[] = [];
    out.push(`<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="color-scheme" content="light">
    <meta name="supported-color-schemes" content="light">
    <title>${e(title)}</title>
    <style>
        :root { color-scheme: light; supported-color-schemes: light; }
        @media (max-width: 620px) {
            .so-pad { padding-left: 20px !important; padding-right: 20px !important; }
            .so-h { font-size: 28px !important; line-height: 34px !important; }
        }
    </style>
</head>
<body style="margin:0; padding:0; background-color:#FFFFFF;">`);
    if (filled(props.preview)) {
        out.push(`<div style="display:none; max-height:0; overflow:hidden; mso-hide:all;">${e(props.preview)}&#8199;&#847;&#8199;&#847;&#8199;&#847;&#8199;&#847;&#8199;&#847;&#8199;&#847;</div>`);
    }
    out.push(`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#FFFFFF" style="background-color:#FFFFFF;">
<tr>
<td align="center">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%; max-width:600px; font-family:${FONT};">
<tr>
<td class="so-pad" style="padding:36px 32px 0;">`);
    if (brand) {
        out.push(`<span style="font-size:18px; line-height:22px; font-weight:600; letter-spacing:-0.02em; color:#151515;">${e(brand)}</span>`);
    } else {
        out.push(`<table role="presentation" cellpadding="0" cellspacing="0" border="0">
<tr>
<td style="padding-right:8px; vertical-align:middle;"><img src="${e(asset('images/email/logo-ink.png'))}" width="18" height="20" alt="" style="display:block; border:0;"></td>
<td style="vertical-align:middle; font-size:18px; line-height:22px; font-weight:600; letter-spacing:-0.02em; color:#151515;">${appName}</td>
</tr>
</table>`);
    }
    out.push(`</td>
</tr>
<tr>
<td class="so-pad" style="padding:0 32px;">
${slot}
</td>
</tr>`);
    if (!brand) {
        out.push(`<tr>
<td class="so-pad" style="padding:48px 32px 0;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
<tr>
<td style="vertical-align:middle;">
<table role="presentation" cellpadding="0" cellspacing="0" border="0">
<tr>
<td style="padding-right:7px; vertical-align:middle;"><img src="${e(asset('images/email/logo-ink.png'))}" width="15" height="17" alt="" style="display:block; border:0;"></td>
<td style="vertical-align:middle; font-size:15px; line-height:20px; font-weight:600; letter-spacing:-0.02em; color:#151515;">${appName}</td>
</tr>
</table>
</td>`);
        if (socials.length > 0) {
            out.push('<td align="right" style="vertical-align:middle;">');
            for (const [icon, label, href] of socials) {
                out.push(
                    `<a href="${e(href)}" style="display:inline-block; margin-left:12px; text-decoration:none;"><img src="${e(asset(`images/email/social-${icon}.png`))}" width="22" height="22" alt="${e(label)}" style="display:inline-block; border:0;"></a>`,
                );
            }
            out.push('</td>');
        }
        out.push(`</tr>
</table>
</td>
</tr>`);
    }
    out.push(`<tr>
<td class="so-pad" style="padding:${brand ? '40px' : '24px'} 32px 48px; font-size:12px; line-height:18px; color:${GREY};">`);
    if (links.length > 0) {
        const items = links.map(([label, href], i) => `${i > 0 ? '&nbsp;&nbsp;&nbsp;|&nbsp;&nbsp;&nbsp;' : ''}<a href="${e(href)}" style="color:${GREY}; text-decoration:underline;">${e(label)}</a>`);
        out.push(`<p style="margin:0 0 14px;">${items.join('\n')}</p>`);
    }
    for (const line of footer) out.push(`<p style="margin:0 0 6px;">${e(line)}</p>`);
    if (props.unsubscribe) {
        out.push(`<p style="margin:0 0 6px;"><a href="${e(props.unsubscribe.url)}" style="color:${GREY}; text-decoration:underline;">${e(props.unsubscribe.label)}</a></p>`);
    }
    if (!brand) out.push(`<p style="margin:0;">&copy; ${now().year} ${e(company)}${e(address !== null ? ` · ${address}` : '')}</p>`);
    out.push(`</td>
</tr>
</table>
</td>
</tr>
</table>
</body>
</html>`);
    return out.join('\n');
}

// ------------------------------------------------------------------ mail.brand

type Row = { name: string; value?: string | null; dot?: string | null; muted?: boolean; tone?: string | null };
type Section = { title?: string | null; rows: Row[]; more?: string | null };

/** resources/views/mail/brand.blade.php */
export function brandHtml(d: Data): string {
    const dots: Record<string, string> = { good: '#30A46C', warn: '#E5A000', bad: '#E5484D', neutral: '#9A9A94' };
    const tones: Record<string, string> = { good: '#18794E', warn: '#AD5700', bad: '#CE2C31', mono: '#62625D' };
    const mark = ({ down: ['#E5484D', 'Alert'], up: ['#30A46C', 'Resolved'] } as Record<string, [string, string]>)[String(d.image ?? '')] ?? null;
    const paragraphs = (d.paragraphs as string[] | undefined) ?? [];
    const out: string[] = [];

    if (mark) {
        out.push(
            `<p style="margin:30px 0 0; font-size:13px; line-height:18px; font-weight:600; color:#62625D;"><span style="display:inline-block; width:7px; height:7px; border-radius:4px; background-color:${mark[0]}; margin-right:7px; vertical-align:1px;"></span>${mark[1]}</p>`,
            `<h1 class="so-h" style="margin:10px 0 24px; font-size:32px; line-height:38px; font-weight:700; letter-spacing:-0.03em; color:#151515;">${e(d.heading)}</h1>`,
        );
    } else {
        out.push(heading(e(d.heading)));
    }

    paragraphs.forEach((p, i) => out.push(text(nl2br(e(p)), { lead: i === 0 })));

    for (const section of (d.sections as Section[] | undefined) ?? []) {
        const rows: string[] = [];
        const titled = !empty(section.title);
        if (titled) {
            rows.push(`<tr>
<td colspan="3" style="padding:12px 0 4px; font-size:11px; line-height:16px; font-weight:600; letter-spacing:0.08em; text-transform:uppercase; color:#8A8A84;">${e(section.title)}</td>
</tr>`);
        }
        (section.rows ?? []).forEach((row, i) => {
            const border = i === 0 && !titled ? '' : 'border-top:1px solid #E6E6E1;';
            const tone = row.tone ?? null;
            const dot = !empty(row.dot)
                ? `<div style="width:7px; height:7px; border-radius:4px; font-size:1px; line-height:1px; background-color:${dots[String(row.dot)] ?? dots.neutral};">&nbsp;</div>`
                : '';
            const nameStyle = row.muted ? 'color:#62625D;' : 'color:#151515; font-weight:500;';
            const strong = tone === 'good' || tone === 'warn' || tone === 'bad' ? 'font-weight:600;' : '';
            rows.push(`<tr>
<td width="16" style="width:16px; padding:11px 0; vertical-align:middle; ${border}">${dot}</td>
<td style="padding:11px 0; vertical-align:middle; font-size:15px; line-height:22px; ${nameStyle} ${border}">${e(row.name)}</td>
<td align="right" style="padding:11px 0 11px 12px; vertical-align:middle; font-size:${tone === 'mono' ? '13px' : '15px'}; line-height:22px; font-family:${tone === 'mono' ? MONO : 'inherit'}; color:${tones[tone ?? ''] ?? '#151515'}; ${strong} ${border}">${filled(row.value ?? null) ? e(row.value) : ''}</td>
</tr>`);
        });
        if (!empty(section.more)) {
            rows.push(`<tr>
<td colspan="3" style="padding:10px 0 12px 16px; border-top:1px solid #E6E6E1; font-size:14px; line-height:20px; color:#62625D;">${e(section.more)}</td>
</tr>`);
        }
        out.push(block(`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">\n${rows.join('\n')}\n</table>`));
    }

    for (const p of (d.after as string[] | undefined) ?? []) out.push(text(nl2br(e(p))));

    const btn = (d.button as Link | null | undefined) ?? null;
    if (btn) out.push(button(btn.url, e(btn.label)));

    const link = (d.link as Link | null | undefined) ?? null;
    if (link) out.push(text(`<a href="${e(link.url)}" style="color:#1621D1; text-decoration:underline;">${e(link.label)}</a>`, { small: true }));

    if (d.note) out.push(text(e(d.note), { small: true, muted: true }));
    if (d.signature) out.push(text(`<span style="font-weight:600; color:#151515;">${e(d.signature)}</span>`, { gap: 0 }));

    return frame(
        {
            title: d.heading as string,
            preview: paragraphs[0] ?? null,
            brand: (d.brand as string | null | undefined) ?? null,
            footer: (d.footer as string[] | undefined) ?? [],
            unsubscribe: (d.unsubscribe as Link | undefined) ?? null,
        },
        out.join('\n'),
    );
}

// ------------------------------------------------------------------ mail.advisory

/** resources/views/mail/advisory.blade.php */
export function advisoryHtml(d: Data): string {
    const tones: Record<string, string> = { good: '#18794E', warn: '#AD5700', bad: '#CE2C31', mono: '#62625D' };
    const dots: Record<string, string> = { good: '#30A46C', warn: '#E5A000', bad: '#E5484D' };
    const out: string[] = [
        `<p style="margin:30px 0 0; font-size:12px; line-height:16px; font-weight:600; letter-spacing:0.08em; text-transform:uppercase; color:#CE2C31;">${e(d.label)}</p>`,
        `<h1 class="so-h" style="margin:10px 0 24px; font-size:32px; line-height:38px; font-weight:700; letter-spacing:-0.03em; color:#151515;">${e(d.subject)}</h1>`,
        text(e(d.greeting), { lead: true }),
    ];

    for (const b of (d.blocks as unknown[][] | undefined) ?? []) {
        switch (b[0]) {
            case 'p':
                out.push(text(nl2br(e(b[1]))));
                break;
            case 'strong':
                out.push(text(`<span style="font-weight:600; color:#151515;">${e(b[1])}</span>`));
                break;
            case 'h':
                out.push(`<h2 style="margin:32px 0 12px; font-size:20px; line-height:28px; font-weight:700; letter-spacing:-0.01em; color:#151515;">${e(b[1])}</h2>`);
                break;
            case 'list':
                out.push(
                    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 16px;">\n${(b[1] as string[])
                        .map(
                            (item) => `<tr>
<td width="18" style="width:18px; padding:2px 0; vertical-align:top; font-size:16px; line-height:26px; color:#8A8A84;">&bull;</td>
<td style="padding:2px 0; font-size:16px; line-height:26px; color:#3F3F3B;">${e(item)}</td>
</tr>`,
                        )
                        .join('\n')}\n</table>`,
                );
                break;
            case 'rows': {
                const rows = (b[1] as (string | null)[][]).map((row, i) => {
                    const tone = row[2] ?? null;
                    const line = i === 0 ? '' : 'border-top:1px solid #E6E6E1;';
                    const dot = tone !== null && dots[tone] !== undefined ? `<div style="width:7px; height:7px; border-radius:4px; font-size:1px; line-height:1px; background-color:${dots[tone]};">&nbsp;</div>` : '';
                    const strong = tone === 'good' || tone === 'warn' || tone === 'bad' ? 'font-weight:600;' : '';
                    return `<tr>
<td width="16" style="width:16px; padding:11px 0; vertical-align:middle; ${line}">${dot}</td>
<td style="padding:11px 0; vertical-align:middle; font-size:15px; line-height:22px; font-weight:500; color:#151515; ${line}">${e(row[0])}</td>
<td align="right" style="padding:11px 0 11px 12px; vertical-align:middle; font-size:${tone === 'mono' ? '13px' : '15px'}; line-height:22px; ${tone === 'mono' ? `font-family:${e(MONO)};` : ''} color:${tones[tone ?? ''] ?? '#151515'}; ${strong} ${line}">${e(row[1])}</td>
</tr>`;
                });
                out.push(block(`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">\n${rows.join('\n')}\n</table>`));
                break;
            }
            case 'button':
                out.push(button(String(b[2] ?? ''), e(b[1])));
                break;
        }
    }

    out.push(text(`<span style="color:#151515;">${nl2br(e(d.signature))}</span>`, { gap: 0 }));

    return frame(
        {
            title: d.subject as string,
            preview: d.label as string,
            footer: (d.footer as string[] | undefined) ?? [],
            unsubscribe: (d.unsubscribe as Link | undefined) ?? null,
        },
        out.join('\n'),
    );
}
