/**
 * App\Support\StatusPages\StatusOgImage: the 1200x630 picture a public status page's link
 * preview shows. PHP draws it with GD; here the same layout is an SVG that sharp turns into
 * a PNG. Text widths are estimated (no font metrics), so long titles are cut a little
 * differently than GD's imagettfbbox would.
 */
import { readFileSync } from 'node:fs';
import { resourcePath } from '@/server/laravel/paths';
import { phpRound } from '@/server/support/Integrations/cloud';
import { StatusReport } from './StatusReport';

type Bag = Record<string, unknown>;

const WIDTH = 1200;
const HEIGHT = 630;
const PAD = 72;
const DAYS = 30;
const ROWS = 4;

const COLOURS: Record<string, string> = {
    [StatusReport.OPERATIONAL]: '#1fa382',
    [StatusReport.DEGRADED]: '#f59e0b',
    [StatusReport.DOWN]: '#e5484d',
    unknown: '#6b6b75',
};

const HEADS: Record<string, string> = {
    [StatusReport.OPERATIONAL]: '#0e493a',
    [StatusReport.DEGRADED]: '#4a3207',
    [StatusReport.DOWN]: '#4c1d1f',
    unknown: '#26262b',
};

export interface OgComponent {
    status: string;
    label: string;
    days: (number | null)[];
}

// Characters XML 1.0 doesn't allow are dropped first, or the SVG won't parse.
const esc = (s: string) => s.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const isNumeric = (v: unknown) => (typeof v === 'number' && Number.isFinite(v)) || (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)));

/** An estimate of Mona Sans' advance width: narrow letters, wide ones and the rest. */
function textWidth(text: string, size: number, bold = false): number {
    let units = 0;
    for (const c of text) {
        if ('il.,:;|!’\'`'.includes(c)) units += 0.28;
        else if ('fjrtI() '.includes(c)) units += 0.36;
        else if ('mwMW@%'.includes(c)) units += 0.86;
        else if (c >= 'A' && c <= 'Z') units += 0.66;
        else units += 0.56;
    }

    return Math.round(units * size * (bold ? 1.04 : 1));
}

function fit(text: string, size: number, width: number, bold = false): string {
    if (textWidth(text, size, bold) <= width) return text;
    let chars = Array.from(text);
    while (chars.length > 1 && textWidth(chars.join('') + '…', size, bold) > width) chars = chars.slice(0, -1);

    return chars.join('').replace(/[ \t\n\r\0\x0B]+$/, '') + '…';
}

function percent(value: number): string {
    return (value >= 99.995 ? '100' : phpRound(value, 2).toFixed(2).replace(/0+$/, '').replace(/\.$/, '')) + '%';
}

function roundedRect(x1: number, y1: number, x2: number, y2: number, radius: number, fill: string): string {
    const r = Math.min(radius, Math.floor((x2 - x1) / 2), Math.floor((y2 - y1) / 2));

    return `<rect x="${x1}" y="${y1}" width="${x2 - x1 + 1}" height="${y2 - y1 + 1}" rx="${r}" fill="${fill}"/>`;
}

function text(x: number, y: number, size: number, fill: string, weight: number, value: string, anchor = 'start'): string {
    return `<text x="${x}" y="${y}" font-family="Mona Sans, Helvetica, Arial, sans-serif" font-size="${Math.round(size * 1.333)}" font-weight="${weight}" fill="${fill}" text-anchor="${anchor}">${esc(value)}</text>`;
}

let mark: string | null | undefined;

function markDataUri(): string | null {
    if (mark !== undefined) return mark;
    try {
        mark = 'data:image/png;base64,' + readFileSync(resourcePath('images/serveros-mark-ink.png')).toString('base64');
    } catch {
        mark = null;
    }

    return mark;
}

export class StatusOgImage {
    static readonly phpClass = 'App\\Support\\StatusPages\\StatusOgImage';

    static readonly WIDTH = WIDTH;

    static readonly HEIGHT = HEIGHT;

    static readonly COLOURS = COLOURS;

    static svg(report: Bag, address: string): string {
        const parts: string[] = [];
        const bg = '#161618';
        const ink = '#f7f7f8';
        const strong = '#e4e4e7';
        const muted = '#787882';
        const line = '#29292f';
        const empty = '#29292f';
        const width = WIDTH - PAD * 2;
        const right = WIDTH - PAD;
        parts.push(`<rect width="${WIDTH}" height="${HEIGHT}" fill="${bg}"/>`);

        const overall = (report.overall ?? {}) as Bag;
        const status = String(overall.status ?? 'unknown');
        const accent = COLOURS[status] ?? COLOURS.unknown;
        const head = HEADS[status] ?? HEADS.unknown;

        const title = String(report.title ?? 'Status');
        let size = 40;
        while (size > 28 && textWidth(title, size, true) > width) size -= 2;
        parts.push(text(PAD, 92, size, ink, 600, fit(title, size, width, true)));

        let components = StatusOgImage.components(report);
        const [top, headEnd, bottom] = [124, 190, 246];
        parts.push(roundedRect(PAD, top, right, bottom, 14, accent));
        parts.push(roundedRect(PAD + 2, top + 2, right - 2, bottom - 2, 12, head));
        parts.push(roundedRect(PAD + 2, headEnd, right - 2, bottom - 2, 12, bg));
        parts.push(`<rect x="${PAD + 2}" y="${headEnd}" width="${right - 2 - (PAD + 2) + 1}" height="15" fill="${bg}"/>`);

        const cx = PAD + 36;
        const cy = Math.trunc((top + headEnd) / 2) + 1;
        parts.push(`<circle cx="${cx}" cy="${cy}" r="14" fill="${accent}"/>`);
        if (status === StatusReport.OPERATIONAL) {
            parts.push(`<polyline points="${cx - 6},${cy} ${cx - 2},${cy + 5} ${cx + 7},${cy - 5}" fill="none" stroke="${head}" stroke-width="3"/>`);
        } else {
            parts.push(`<line x1="${cx}" y1="${cy - 7}" x2="${cx}" y2="${cy + 2}" stroke="${head}" stroke-width="3"/><circle cx="${cx}" cy="${cy + 7}" r="2" fill="${head}"/>`);
        }
        const label = status === StatusReport.OPERATIONAL ? 'We’re fully operational' : String(overall.label ?? 'Not reporting');
        parts.push(text(PAD + 64, headEnd - 22, 26, ink, 500, label));

        const up = components.filter((c) => c.status === StatusReport.OPERATIONAL).length;
        const summary = [
            components.length > 0 ? `${up} of ${components.length} ` + (components.length === 1 ? 'service' : 'services') + ' up' : null,
            report.uptimePercent !== null && report.uptimePercent !== undefined ? percent(Number(report.uptimePercent)) + ' uptime over 90 days' : null,
        ].filter((s): s is string => s !== null && s !== '');
        parts.push(text(PAD + 28, bottom - 20, 20, muted, 500, summary.join('  ·  ')));

        const rank: Record<string, number> = { [StatusReport.DOWN]: 0, [StatusReport.DEGRADED]: 1, unknown: 2, [StatusReport.OPERATIONAL]: 3 };
        components = [...components].sort((a, b) => (rank[a.status] ?? 2) - (rank[b.status] ?? 2));
        let y = 286;
        components.slice(0, ROWS).forEach((component, i) => {
            if (i > 0) parts.push(`<line x1="${PAD}" y1="${y - 16}" x2="${right}" y2="${y - 16}" stroke="${line}" stroke-width="1"/>`);
            parts.push(`<circle cx="${PAD + 6}" cy="${y + 9}" r="6" fill="${COLOURS[component.status] ?? COLOURS.unknown}"/>`);
            const uptime = StatusOgImage.uptime(component.days);
            const uptimeText = uptime === null ? '' : percent(uptime);
            const uptimeWidth = textWidth(uptimeText, 18);
            parts.push(text(PAD + 24, y + 17, 20, strong, 500, fit(component.label, 20, width - 24 - uptimeWidth - 24)));
            if (uptimeText !== '') parts.push(text(right, y + 16, 18, muted, 500, uptimeText, 'end'));

            const days = component.days.slice(-DAYS);
            if (days.length > 0) {
                const gap = 4;
                const barWidth = (width - gap * (DAYS - 1)) / DAYS;
                const offset = DAYS - days.length;
                days.forEach((value, d) => {
                    const x = phpRound(PAD + (offset + d) * (barWidth + gap));
                    let fill: string;
                    if (value === null) fill = empty;
                    else if (value >= 99.9) fill = COLOURS[StatusReport.OPERATIONAL];
                    else if (value >= 95) fill = COLOURS[StatusReport.DEGRADED];
                    else fill = COLOURS[StatusReport.DOWN];
                    parts.push(roundedRect(x, y + 30, phpRound(x + barWidth), y + 46, 2, fill));
                });
            }
            y += 70;
        });
        if (components.length === 0) parts.push(text(PAD, y + 17, 20, muted, 500, 'Nothing is listed on this page yet.'));

        const more = components.length - ROWS;
        const foot = fit(address, 18, width - 240) + (more > 0 ? `  ·  ${more} more ` + (more === 1 ? 'service' : 'services') : '');
        parts.push(text(PAD, 598, 18, muted, 500, foot));
        const logo = markDataUri();
        if (logo !== null) {
            const x = right - textWidth('ServerOS', 20, true);
            parts.push(`<image x="${x - 34}" y="574" width="24" height="27" href="${logo}" style="filter: invert(1)"/>`);
            parts.push(text(x, 598, 20, ink, 600, 'ServerOS'));
        }

        return `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}">${parts.join('')}</svg>`;
    }

    static async png(report: Bag, address: string): Promise<Buffer> {
        const sharp = (await import('sharp')).default;

        return sharp(Buffer.from(StatusOgImage.svg(report, address))).png({ compressionLevel: 6 }).toBuffer();
    }

    static components(report: Bag): OgComponent[] {
        const components: OgComponent[] = [];
        const sections = Array.isArray(report.sections) ? (report.sections as Bag[]) : [];
        for (const section of sections) {
            const list = Array.isArray(section?.components) ? (section.components as Bag[]) : [];
            for (const component of list) {
                const uptime = (component.uptime ?? null) as Bag | null;
                const days = Array.isArray(uptime?.days) ? (uptime!.days as unknown[]) : [];
                components.push({
                    status: typeof component.status === 'string' ? component.status : 'unknown',
                    label: typeof component.label === 'string' ? component.label : '',
                    days: days.map((v) => (isNumeric(v) ? Number(v) : null)),
                });
            }
        }

        return components;
    }

    private static uptime(days: (number | null)[]): number | null {
        const known = days.slice(-DAYS).filter((v): v is number => v !== null);

        return known.length === 0 ? null : known.reduce((a, b) => a + b, 0) / known.length;
    }
}
