/**
 * App\Support\Security\SecurityDiscord (app/Support/Security/SecurityDiscord.php): the public
 * security feed: notable new vulnerabilities posted to a Discord channel through a webhook
 * (services.discord.security_webhook). Never anything about a customer: no names, no counts.
 */
import { Http } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { config } from '@/server/laravel/config';
import { app } from '@/server/laravel/container';
import { Str } from '@/server/laravel/str';
import { report } from '@/server/log';
import { Vulnerability } from '@/server/models/Vulnerability';
import { filled, Vulnerabilities } from './Vulnerabilities';

const COLOURS: Record<string, number> = {
    critical: 0xe5484d,
    high: 0xf76b15,
    medium: 0xe2a03f,
    low: 0x3b7bff,
    unknown: 0x8b8d98,
};

/** number_format($n, $decimals): half away from zero, thousands with commas. */
function numberFormat(n: number, decimals: number): string {
    const factor = 10 ** decimals;
    const rounded = (Math.sign(n) * Math.round(Math.abs(n) * factor)) / factor;
    const [whole, frac] = Math.abs(rounded).toFixed(decimals).split('.');
    return (rounded < 0 ? '-' : '') + whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (frac !== undefined ? '.' + frac : '');
}

/** array_filter() without a callback: drops null, false, '', 0 and empty arrays. */
function arrayFilter(values: Record<string, unknown>): Record<string, unknown> {
    return Object.fromEntries(
        Object.entries(values).filter(([, v]) => v !== null && v !== undefined && v !== false && v !== '' && v !== 0 && !(Array.isArray(v) && v.length === 0)),
    );
}

export class SecurityDiscord {
    static phpClass = 'App\\Support\\Security\\SecurityDiscord';

    /** Posts a run, so a busy day can't flood the channel. */
    static readonly PER_RUN = 5;

    static make(): SecurityDiscord {
        return app.make<SecurityDiscord>(SecurityDiscord.phpClass, () => new SecurityDiscord());
    }

    configured(): boolean {
        return filled(config('services.discord.security_webhook'));
    }

    /** Post what's new and notable. Returns how many went. */
    async announce(): Promise<number> {
        if (!this.configured()) return 0;

        let posted = 0;
        for (const vulnerability of await this.notable()) {
            if (posted >= SecurityDiscord.PER_RUN) break;
            try {
                (await Http.timeout(10).post(this.webhook(), this.message(vulnerability))).throw();
                await vulnerability.forceFill({ announced_at: now() }).saveQuietly();
                posted++;
            } catch (e) {
                report(e);
                break;
            }
        }

        return posted;
    }

    /** New and notable: added to CISA's list in the last three days, or published in the last fortnight, and not posted yet. */
    async notable(): Promise<Vulnerability[]> {
        const candidates = await Vulnerability.query()
            .whereNull('announced_at')
            .where((q) =>
                q.where('exploited_since', '>=', now().subDays(3).startOfDay()).orWhere((q2) => q2.where('severity', 'critical').where('published_at', '>=', now().subDays(14))),
            )
            .orderByDesc('exploited')
            .orderByDesc('cvss')
            .limit(200)
            .get();

        const out: Vulnerability[] = [];
        for (const v of candidates) {
            if (Vulnerabilities.watched(v.products) || (await v.findings().exists())) out.push(v);
        }
        return out;
    }

    message(v: Vulnerability): Record<string, unknown> {
        const fields: Record<string, unknown>[] = [{ name: 'Severity', value: v.severityLabel(), inline: true }];
        if (v.exploited) {
            fields.push({
                name: 'Exploited',
                value: 'Yes, on CISA’s list' + (v.exploited_since ? ' since ' + v.exploited_since.toFormattedDateString() : '') + (v.ransomware ? ', used by ransomware' : ''),
                inline: true,
            });
        }
        if (v.epss !== null && v.epss !== undefined) {
            fields.push({ name: 'Chance of attacks (EPSS)', value: numberFormat(v.epss * 100, v.epss < 0.01 ? 2 : 0) + '% in 30 days', inline: true });
        }
        if (v.products !== null && v.products.length > 0) {
            fields.push({ name: 'Affects', value: Str.limit(v.products.slice(0, 6).join(', '), 200), inline: false });
        }
        if (v.advisories !== null && v.advisories.length > 0) {
            fields.push({ name: 'Advisories', value: Str.limit(v.advisories.join(', '), 200), inline: false });
        }

        const title = v.title !== null ? `${v.cve}: ${v.title}` : v.cve;

        return {
            allowed_mentions: { parse: [] },
            embeds: [
                arrayFilter({
                    title: Str.limit(title, 250),
                    url: v.url(),
                    description:
                        Str.limit(String(v.summary ?? ''), 900) +
                        '\n\nConnected machines are checked for this automatically, and you’ll get an email if an update on yours fixes it.',
                    color: COLOURS[v.exploited ? 'critical' : v.severity] ?? COLOURS.unknown,
                    fields,
                    footer: { text: 'ServerOS security feed' },
                    timestamp: (v.exploited_since ?? v.published_at)?.toIso8601String() ?? null,
                }),
            ],
        };
    }

    private webhook(): string {
        return String(config('services.discord.security_webhook') ?? '').replace(/\/+$/, '');
    }
}
