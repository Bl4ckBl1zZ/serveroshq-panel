/**
 * App\Support\Security\Feeds (app/Support/Security/Feeds.php): the free vulnerability feeds,
 * each read as its owner asks: OSV (by package and version), CISA's Known Exploited
 * Vulnerabilities catalog (only when it's changed), NVD (scores, descriptions and newly
 * published critical CVEs, spaced out), and FIRST's EPSS. Every entry comes back as a plain
 * object for Vulnerabilities.record().
 *
 * Resolve it with `Feeds.make()` (the container, under the PHP class name), so a test can bind one.
 */
import { Http } from '@/server/httpClient';
import { RequestException } from '@/server/httpClient/exceptions';
import type { PendingRequest } from '@/server/httpClient/PendingRequest';
import { Response } from '@/server/httpClient/Response';
import { Cache } from '@/server/laravel/cache';
import { Carbon } from '@/server/laravel/carbon';
import { now } from '@/server/laravel/clock';
import { config } from '@/server/laravel/config';
import { app } from '@/server/laravel/container';
import { Str } from '@/server/laravel/str';
import { runningUnitTests } from '@/server/http/middleware/framework/PreventRequestForgery';
import { Vulnerability } from '@/server/models/Vulnerability';
import { Cvss } from './Cvss';
import { filled, isNumeric, type FeedEntry } from './Vulnerabilities';

type Bag = Record<string, unknown>;

export interface OsvQuery {
    ecosystem: string;
    name: string;
    version: string;
}

/** OSV takes up to 1000 queries a request. */
const OSV_BATCH = 1000;

const isBag = (v: unknown): v is Bag => v !== null && typeof v === 'object';
/** PHP (array) cast of a decoded JSON value. */
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : isBag(v) ? Object.values(v) : v === null || v === undefined ? [] : [v]);
const chunk = <T>(items: T[], size: number): T[][] => {
    const out: T[][] = [];
    for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
    return out;
};
const unique = <T>(items: T[]): T[] => [...new Set(items)];
/** array_column($rows, $key) for JSON rows. */
const column = (rows: unknown, key: string): unknown[] =>
    list(rows)
        .filter(isBag)
        .filter((row) => Object.hasOwn(row, key) && row[key] !== null)
        .map((row) => row[key]);

/** PHP rawurlencode(). */
function rawurlencode(value: string): string {
    return encodeURIComponent(value).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
}

function date(value: unknown): string | null {
    if (typeof value !== 'string' || value === '') return null;
    try {
        const parsed = Carbon.parse(value);
        if (Number.isNaN(parsed.getTime())) return null;
        return parsed.utc().toDateTimeString();
    } catch {
        return null;
    }
}

export class Feeds {
    static phpClass = 'App\\Support\\Security\\Feeds';

    static readonly OSV = 'https://api.osv.dev/v1';
    static readonly KEV = 'https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json';
    static readonly NVD = 'https://services.nvd.nist.gov/rest/json/cves/2.0';
    static readonly EPSS = 'https://api.first.org/data/v1/epss';

    private lastNvd: number | null = null;

    static make(): Feeds {
        return app.make<Feeds>(Feeds.phpClass, () => new Feeds());
    }

    /** The OSV ids affecting each query, in the queries' order. */
    async osvAffecting(queries: OsvQuery[]): Promise<string[][]> {
        const out: string[][] = [];
        for (const part of chunk(queries, OSV_BATCH)) {
            const body = {
                queries: part.map((q) => ({ package: { name: q.name, ecosystem: q.ecosystem }, version: q.version })),
            };
            const results = list((await this.http().timeout(60).post(`${Feeds.OSV}/querybatch`, body)).throw().json('results') ?? []);

            for (const [i, query] of part.entries()) {
                const result = (isBag(results[i]) ? results[i] : {}) as Bag;
                let ids = column(result.vulns ?? [], 'id');
                // A package with hundreds of entries comes in pages.
                let token = result.next_page_token ?? null;
                for (let page = 0; typeof token === 'string' && token !== '' && page < 10; page++) {
                    const next = ((await this.http()
                        .timeout(60)
                        .post(`${Feeds.OSV}/query`, {
                            package: { name: query.name, ecosystem: query.ecosystem },
                            version: query.version,
                            page_token: token,
                        })).throw().json() ?? {}) as Bag;
                    ids = [...ids, ...column(next.vulns ?? [], 'id')];
                    token = next.next_page_token ?? null;
                }
                out.push(unique(ids.filter((id): id is string => typeof id === 'string')));
            }
        }
        return out;
    }

    /** OSV entries by id, parsed, each kept a day. */
    async osvEntries(ids: string[]): Promise<Record<string, FeedEntry[]>> {
        const out: Record<string, FeedEntry[]> = {};
        const missing: string[] = [];
        for (const id of unique(ids)) {
            const cached = await Cache.get(`security:osv2:${id}`);
            if (Array.isArray(cached)) out[id] = cached as FeedEntry[];
            else missing.push(id);
        }

        for (const part of chunk(missing, 16)) {
            const responses = await Http.pool((pool) =>
                part.map((id) =>
                    pool
                        .as(id)
                        .withHeaders({ 'User-Agent': Feeds.userAgent() })
                        .timeout(30)
                        .get(`${Feeds.OSV}/vulns/${rawurlencode(id)}`),
                ),
            );
            for (const id of part) {
                const response = responses[id] ?? null;
                if (!(response instanceof Response) || !response.successful() || !isBag(response.json())) continue;
                out[id] = Feeds.parseOsv(response.json() as Bag);
                await Cache.put(`security:osv2:${id}`, out[id] as never, now().addDay());
            }
        }
        return out;
    }

    /** One OSV entry as an entry per CVE it's about (or one under its own id when it names none). */
    static parseOsv(osv: Bag): FeedEntry[] {
        const id = String(osv.id ?? '');
        const aliases = [...list(osv.upstream ?? []), ...list(osv.aliases ?? [])];
        let cves = unique(aliases.filter((a): a is string => typeof a === 'string' && /^CVE-\d{4}-\d+$/.test(a)));
        if (/^CVE-\d{4}-\d+$/.test(id)) cves = unique([id, ...cves]);

        let rating: string | null = null;
        let score: number | null = null;
        for (const severity of list(osv.severity ?? [])) {
            const s = (isBag(severity) ? severity : {}) as Bag;
            const type = String(s.type ?? '');
            const value = String(s.score ?? '');
            if (type === 'Ubuntu') {
                rating = Feeds.rating(value);
            } else if (type.startsWith('CVSS_V3')) {
                const vector = Cvss.score(value);
                score = vector !== null && vector > (score ?? 0) ? vector : score;
            }
        }
        // AlmaLinux and Rocky lead with Red Hat's rating: "Important: openssl security update".
        let title = typeof osv.summary === 'string' ? osv.summary.trim() : null;
        const m = title !== null ? /^(Critical|Important|Moderate|Low):\s*(.+)$/i.exec(title) : null;
        if (title !== null && m) {
            rating ??= Feeds.rating(m[1]);
            title = m[2];
        }

        const advisories = [id, ...list(osv.related ?? [])].filter((a): a is string => typeof a === 'string' && /^(USN|DSA|DLA|ALSA|RLSA|RHSA)-/.test(a));
        const references = column(osv.references ?? [], 'url')
            .filter((u): u is string => typeof u === 'string')
            .slice(0, 8);
        const products = unique(
            list(osv.affected ?? [])
                .map((a) => (isBag(a) && isBag(a.package) ? (a.package.name ?? null) : null))
                .filter((n): n is string => typeof n === 'string'),
        );

        // The first fixed version of each package it's about, by ecosystem.
        const fixed: Record<string, string> = {};
        for (const affected of list(osv.affected ?? [])) {
            const pkg = isBag(affected) && isBag(affected.package) ? affected.package : {};
            const ecosystem = pkg.ecosystem ?? null;
            const name = pkg.name ?? null;
            if (typeof ecosystem !== 'string' || typeof name !== 'string') continue;
            for (const range of list((affected as Bag).ranges ?? [])) {
                for (const event of list(isBag(range) ? (range.events ?? []) : [])) {
                    const value = isBag(event) ? event.fixed : null;
                    if (typeof value === 'string' && value !== '') fixed[`${ecosystem}|${name}`] ??= value;
                }
            }
        }

        const details = typeof osv.details === 'string' ? osv.details.trim() : '';
        const base: FeedEntry = {
            fixed,
            title: title !== null && title !== '' ? Str.limit(title, 290) : null,
            summary: details !== '' ? Str.limit(details, 2000) : null,
            severity: rating ?? Vulnerability.severityFromScore(score),
            severity_by: rating !== null ? 'distro' : score !== null ? 'cvss' : null,
            cvss: score,
            published_at: date(osv.published ?? null),
            advisories,
            references,
            products: products.slice(0, 6),
            source: 'osv',
        };

        return (cves.length === 0 ? [id] : cves).map((cve) => ({ cve, ...base }));
    }

    /** CISA's catalog, when it's changed since the last read (null when it hasn't). */
    async kev(): Promise<FeedEntry[] | null> {
        const etag = await Cache.get('security:kev:etag');
        const response = await this.http()
            .timeout(60)
            .withHeaders(typeof etag === 'string' ? { 'If-None-Match': etag } : {})
            .get(Feeds.KEV);

        if (response.status() === 304) return null;
        response.throw();

        const out: FeedEntry[] = [];
        for (const row of list(response.json('vulnerabilities'))) {
            if (!isBag(row) || typeof row.cveID !== 'string') continue;
            out.push({
                cve: row.cveID,
                title: typeof row.vulnerabilityName === 'string' ? Str.limit(row.vulnerabilityName, 290) : null,
                summary: typeof row.shortDescription === 'string' ? Str.limit(row.shortDescription, 2000) : null,
                exploited_since: typeof row.dateAdded === 'string' ? row.dateAdded : null,
                ransomware: String(row.knownRansomwareCampaignUse ?? '').toLowerCase() === 'known',
                products: [row.vendorProject ?? null, row.product ?? null].filter((p): p is string => typeof p === 'string'),
                source: 'kev',
            });
        }

        const tag = response.header('ETag');
        if (tag !== '') await Cache.forever('security:kev:etag', tag);

        return out;
    }

    /** One CVE as NVD has it, or null if NVD doesn't (yet). */
    async nvdCve(cve: string): Promise<FeedEntry | null> {
        const rows = await this.nvd({ cveId: cve });
        return rows[0] ?? null;
    }

    /** Critical CVEs NVD published between the two times, at most 2000. */
    async nvdCritical(from: Carbon, to: Carbon): Promise<FeedEntry[]> {
        return this.nvd({
            pubStartDate: from.copy().utc().format('Y-m-d\\TH:i:s.v\\Z'),
            pubEndDate: to.copy().utc().format('Y-m-d\\TH:i:s.v\\Z'),
            cvssV3Severity: 'CRITICAL',
            resultsPerPage: 2000,
        });
    }

    private async nvd(query: Record<string, string | number>): Promise<FeedEntry[]> {
        await this.spaceNvd();
        const key = config('services.nvd.key');
        const response = await this.http()
            .timeout(60)
            .withHeaders(filled(key) ? { apiKey: String(key) } : {})
            .get(Feeds.NVD, query);
        if (response.status() === 404) return [];
        response.throw();

        return list(response.json('vulnerabilities'))
            .map((row) => (isBag(row) && isBag(row.cve) ? Feeds.parseNvd(row.cve) : null))
            .filter((row): row is FeedEntry => row !== null && row !== undefined && Object.keys(row).length > 0);
    }

    static parseNvd(cve: Bag): FeedEntry | null {
        if (typeof cve.id !== 'string') return null;

        let summary: string | null = null;
        for (const description of list(cve.descriptions ?? [])) {
            if (isBag(description) && (description.lang ?? '') === 'en' && typeof description.value === 'string') {
                summary = Str.limit(description.value.trim(), 2000);
                break;
            }
        }

        // NVD's own score first, then the reporter's; newest CVSS version first.
        let score: number | null = null;
        const metrics = (isBag(cve.metrics) ? cve.metrics : {}) as Bag;
        for (const version of ['cvssMetricV40', 'cvssMetricV31', 'cvssMetricV30']) {
            const rows = list(metrics[version] ?? []).map((r) => (isBag(r) ? r : {}));
            rows.sort((a, b) => ((a.type ?? '') === 'Primary' ? 0 : 1) - ((b.type ?? '') === 'Primary' ? 0 : 1));
            const data = rows[0]?.cvssData;
            const value = isBag(data) ? (data.baseScore ?? null) : null;
            if (isNumeric(value)) {
                score = Number(value);
                break;
            }
        }

        const products: string[] = [];
        for (const configuration of list(cve.configurations ?? [])) {
            for (const node of list(isBag(configuration) ? (configuration.nodes ?? []) : [])) {
                for (const match of list(isBag(node) ? (node.cpeMatch ?? []) : [])) {
                    const parts = String((isBag(match) ? match.criteria : null) ?? '').split(':');
                    if (parts.length > 4) products.push(parts[3], parts[4]);
                }
            }
        }
        for (const affected of list(cve.affected ?? [])) {
            for (const data of list(isBag(affected) ? (affected.affectedData ?? []) : [])) {
                for (const field of ['vendor', 'product', 'packageName']) {
                    if (isBag(data) && typeof data[field] === 'string') products.push(data[field] as string);
                }
            }
        }

        return {
            cve: cve.id,
            summary,
            cvss: score,
            severity: Vulnerability.severityFromScore(score),
            severity_by: score !== null ? 'nvd' : null,
            published_at: date(cve.published ?? null),
            references: column(cve.references ?? [], 'url')
                .filter((u): u is string => typeof u === 'string')
                .slice(0, 8),
            products: unique(products.filter((p) => p !== '' && p !== '*')).slice(0, 12),
            source: 'nvd',
        };
    }

    /** EPSS scores by CVE, 100 a request. */
    async epss(cves: string[]): Promise<Record<string, number>> {
        const out: Record<string, number> = {};
        for (const part of chunk(unique(cves), 100)) {
            const rows = list((await this.http().timeout(30).get(Feeds.EPSS, { cve: part.join(','), limit: 100 })).throw().json('data') ?? []);
            for (const row of rows) {
                if (isBag(row) && typeof row.cve === 'string' && isNumeric(row.epss)) out[row.cve] = Number(row.epss);
            }
        }
        return out;
    }

    /** Ubuntu's priorities and Red Hat's ratings, as ours. */
    static rating(value: string): string | null {
        switch (value.trim().toLowerCase()) {
            case 'critical':
                return 'critical';
            case 'high':
            case 'important':
                return 'high';
            case 'medium':
            case 'moderate':
                return 'medium';
            case 'low':
            case 'negligible':
                return 'low';
            default:
                return null;
        }
    }

    static userAgent(): string {
        return 'ServerOS-SecurityWatch/1.0 (+' + String(config('app.url') ?? '').replace(/\/+$/, '') + '/security)';
    }

    /** NVD without a key: one request every 6 seconds; with one, every 0.6. */
    private async spaceNvd(): Promise<void> {
        const gap = filled(config('services.nvd.key')) ? 0.6 : 6.0;
        if (this.lastNvd !== null && !runningUnitTests()) {
            const wait = gap - (performance.now() / 1000 - this.lastNvd);
            if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait * 1000));
        }
        this.lastNvd = performance.now() / 1000;
    }

    private http(): PendingRequest {
        // Tried again when the feed is down or busy, not when it says no.
        return Http.withHeaders({ 'User-Agent': Feeds.userAgent() })
            .acceptJson()
            .retry(2, runningUnitTests() ? 0 : 2000, (e: unknown) => !(e instanceof RequestException) || e.response.serverError() || e.response.status() === 429, false);
    }
}
