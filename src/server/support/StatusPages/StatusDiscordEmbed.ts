/**
 * App\Support\StatusPages\StatusDiscordEmbed: the Discord components-v2 card a status page's
 * link unfurls to (the `discord` meta tag), kept under Discord's size limit.
 */
import { phpRound } from '@/server/support/Integrations/cloud';
import { type Report, StatusReport } from './StatusReport';

type Bag = Record<string, unknown>;

const MAX_BYTES = 3000;
const ROOM = 120;

const DOTS: Record<string, string> = {
    [StatusReport.OPERATIONAL]: '🟢',
    [StatusReport.DEGRADED]: '🟡',
    [StatusReport.DOWN]: '🔴',
};

/** mb_strwidth(): East Asian wide and full-width characters count 2. */
function charWidth(cp: number): number {
    return (cp >= 0x1100 && cp <= 0x115f) || (cp >= 0x2e80 && cp <= 0xa4cf) || (cp >= 0xac00 && cp <= 0xd7a3) || (cp >= 0xf900 && cp <= 0xfaff) || (cp >= 0xfe30 && cp <= 0xfe4f) || (cp >= 0xff00 && cp <= 0xff60) || (cp >= 0xffe0 && cp <= 0xffe6) || (cp >= 0x1f300 && cp <= 0x1f64f) || (cp >= 0x1f900 && cp <= 0x1f9ff) || (cp >= 0x20000 && cp <= 0x3fffd)
        ? 2
        : 1;
}

/** mb_strimwidth($text, 0, $width, $marker). */
export function mbStrimwidth(text: string, width: number, marker: string): string {
    const chars = Array.from(text);
    const total = chars.reduce((sum, c) => sum + charWidth(c.codePointAt(0)!), 0);
    if (total <= width) return text;
    const room = width - Array.from(marker).reduce((sum, c) => sum + charWidth(c.codePointAt(0)!), 0);
    let used = 0;
    let out = '';
    for (const c of chars) {
        const w = charWidth(c.codePointAt(0)!);
        if (used + w > room) break;
        used += w;
        out += c;
    }

    return out + marker;
}

export class StatusDiscordEmbed {
    static readonly phpClass = 'App\\Support\\StatusPages\\StatusDiscordEmbed';

    static readonly MAX_BYTES = MAX_BYTES;

    static payload(report: Report, url: string, colour: string): { component: Bag } {
        const uptime = report.uptimePercent === null ? null : StatusDiscordEmbed.percent(Number(report.uptimePercent)) + ' uptime over 90 days';
        const head =
            '## [' + StatusDiscordEmbed.escape(String(report.title)) + '](' + url + ')\n' +
            (DOTS[report.overall.status] ?? '⚪') + ' **' + StatusDiscordEmbed.escape(String(report.overall.label)) + '**' +
            (uptime !== null ? ' · ' + uptime : '');

        const top: Bag[] = [
            {
                type: 9,
                components: [{ type: 10, content: head }],
                accessory: { type: 2, style: 5, url, label: 'Open status page' },
            },
        ];
        const noticeText = report.notice?.text;
        if (typeof noticeText === 'string' && noticeText !== '') {
            top.push({ type: 10, content: '> ' + StatusDiscordEmbed.escape(mbStrimwidth(noticeText, 200, '…')) });
        }

        const updated = typeof report.updatedAt === 'string' ? Date.parse(report.updatedAt) : NaN;
        const footer: Bag = { type: 10, content: '-# ' + (Number.isFinite(updated) && updated !== 0 ? `Updated <t:${Math.floor(updated / 1000)}:R> · ` : '') + 'ServerOS' };

        const lines: string[] = [];
        let total = 0;
        outer: for (const section of report.sections) {
            let first = true;
            for (const component of section.components) {
                total++;
                const percent = component.uptime?.percent;
                const line =
                    (first && section.name !== null ? '**' + StatusDiscordEmbed.escape(String(section.name)) + '**\n' : '') +
                    (DOTS[component.status] ?? '⚪') + ' ' + StatusDiscordEmbed.escape(String(component.label)) +
                    (percent !== null && percent !== undefined ? ' · ' + StatusDiscordEmbed.percent(Number(percent)) : '');

                const trial = StatusDiscordEmbed.build(top, [...lines, line], footer, colour);
                if (Buffer.byteLength(StatusDiscordEmbed.encode(trial)) > MAX_BYTES - ROOM) break outer;
                lines.push(line);
                first = false;
            }
        }
        if (lines.length < total) lines.push('-# and ' + (total - lines.length) + ' more on the page');

        return StatusDiscordEmbed.build(top, lines, footer, colour);
    }

    /** json_encode with JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_HEX_TAG | JSON_HEX_AMP. */
    static encode(payload: { component: Bag }): string {
        return JSON.stringify(payload)
            .replace(/</g, '\\u003C')
            .replace(/>/g, '\\u003E')
            .replace(/&/g, '\\u0026')
            .replace(/\u2028/g, '\\u2028')
            .replace(/\u2029/g, '\\u2029');
    }

    private static build(top: Bag[], lines: string[], footer: Bag, colour: string): { component: Bag } {
        const components = [...top];
        if (lines.length > 0) {
            components.push({ type: 14, spacing: 1 });
            components.push({ type: 10, content: lines.join('\n') });
        }
        components.push(footer);

        return {
            component: {
                type: 17,
                accent_color: parseInt(colour.replace(/^#+/, ''), 16) || 0,
                components,
            },
        };
    }

    private static percent(value: number): string {
        return phpRound(value, 2).toFixed(2).replace(/0+$/, '').replace(/\.$/, '') + '%';
    }

    private static escape(text: string): string {
        return text.replace(/([\\*_~`|[\]()])/gu, '\\$1');
    }
}
