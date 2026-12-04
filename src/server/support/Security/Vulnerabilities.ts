/**
 * App\Support\Security\Vulnerabilities (app/Support/Security/Vulnerabilities.php): keeps one
 * row per CVE, whichever feeds have spoken about it. A distro's own rating beats a CVSS score;
 * otherwise the higher score wins. CISA saying it's exploited always sticks.
 */
import { Cache } from '@/server/laravel/cache';
import { Carbon } from '@/server/laravel/carbon';
import { config } from '@/server/laravel/config';
import { Vulnerability } from '@/server/models/Vulnerability';

/** Whose word on severity wins: lower beats higher. */
const TRUST: Record<string, number> = { distro: 0, nvd: 1, cvss: 2 };

export type FeedEntry = Record<string, unknown>;

/** PHP filled(): not null, not '' after trim, not an empty array. */
export function filled(value: unknown): boolean {
    if (value === null || value === undefined) return false;
    if (typeof value === 'string') return value.trim() !== '';
    if (Array.isArray(value)) return value.length > 0;
    return true;
}

/** PHP is_numeric for JSON values. */
export function isNumeric(value: unknown): boolean {
    if (typeof value === 'number') return Number.isFinite(value);
    if (typeof value === 'string') return /^\s*[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?\s*$/.test(value);
    return false;
}

function strings(list: unknown): string[] {
    if (Array.isArray(list)) return list.filter((v): v is string => typeof v === 'string');
    if (list !== null && typeof list === 'object') return Object.values(list).filter((v): v is string => typeof v === 'string');
    return [];
}

export const Vulnerabilities = {
    phpClass: 'App\\Support\\Security\\Vulnerabilities',

    async record(entry: FeedEntry): Promise<Vulnerability> {
        const source = String(entry.source ?? 'osv');
        const vulnerability = await Vulnerability.query().firstOrNew({ cve: String(entry.cve) });
        const fresh = !vulnerability.exists;

        vulnerability.title ??= (entry.title as string | null | undefined) ?? null;
        if (filled(entry.summary) && (vulnerability.summary == null || source === 'nvd')) {
            vulnerability.summary = entry.summary as string;
        }

        // Severity: a distro's own rating, else NVD's score, else a CVSS vector OSV gave.
        const severity = String(entry.severity ?? 'unknown');
        const by = (entry.severity_by ?? null) as string | null;
        if (
            severity !== 'unknown' &&
            by !== null &&
            Object.hasOwn(TRUST, by) &&
            (vulnerability.severity_by == null || TRUST[by] <= (TRUST[vulnerability.severity_by] ?? 9))
        ) {
            vulnerability.severity = severity;
            vulnerability.severity_by = by;
        }
        vulnerability.severity ??= 'unknown';
        if (isNumeric(entry.cvss) && (source === 'nvd' || vulnerability.cvss == null)) {
            vulnerability.cvss = Number(entry.cvss);
        }

        if (filled(entry.published_at)) {
            const published = Carbon.parse(entry.published_at as string);
            if (vulnerability.published_at == null || published.lt(vulnerability.published_at)) {
                vulnerability.published_at = published;
            }
        }
        if (filled(entry.exploited_since)) {
            vulnerability.exploited = true;
            vulnerability.exploited_since = Carbon.parse(entry.exploited_since as string);
            vulnerability.ransomware = Boolean(entry.ransomware ?? false);
            // CISA's name for it reads better than a distro's "openssl security update".
            if (filled(entry.title)) vulnerability.title = entry.title as string;
        }

        vulnerability.sources = Vulnerability.merge(vulnerability.sources, [source]);
        vulnerability.advisories = Vulnerability.merge(vulnerability.advisories, strings(entry.advisories ?? []), 12);
        vulnerability.references = Vulnerability.merge(vulnerability.references, strings(entry.references ?? []), 10);
        vulnerability.products = Vulnerability.merge(vulnerability.products, strings(entry.products ?? []), 12);

        // New to us but already on CISA's list.
        if (fresh && !vulnerability.exploited) {
            const kev = ((await Cache.get('security:kev')) as Record<string, { since: string; ransomware: boolean }> | null)?.[vulnerability.cve] ?? null;
            if (kev !== null && typeof kev === 'object') {
                vulnerability.exploited = true;
                vulnerability.exploited_since = Carbon.parse(kev.since);
                vulnerability.ransomware = Boolean(kev.ransomware);
                vulnerability.sources = Vulnerability.merge(vulnerability.sources, ['kev']);
            }
        }

        if (vulnerability.isDirty()) await vulnerability.save();

        return vulnerability;
    },

    /** Whether NVD or CISA's products include something on the watchlist. */
    watched(products: unknown[] | null | undefined): boolean {
        const watch = new Set(((config<unknown[]>('security.cves.watchlist', []) ?? []) as unknown[]).map(String));
        for (const product of products ?? []) {
            const name = String(product ?? '')
                .toLowerCase()
                .replace(/[^a-z0-9]/g, '');
            if (name !== '' && watch.has(name)) return true;
        }
        return false;
    },
};
