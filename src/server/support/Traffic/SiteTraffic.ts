/**
 * App\Support\Traffic\SiteTraffic (app/Support/Traffic/SiteTraffic.php): an app's traffic over
 * a range, as the Traffic tab, get_site_traffic and the API show it: totals, a series of points,
 * and the top paths and referrers. The last hour and day use minutes, longer ranges use hours.
 *
 * PHP sums each slot in SQL (selectRaw ... groupBy slot); here the rows are summed per slot in
 * memory, which gives the same numbers.
 */
import { sql } from 'kysely';
import { now } from '@/server/laravel/clock';
import type { Machine } from '@/server/models/Machine';
import { TrafficRollup } from '@/server/models/TrafficRollup';
import { DeployRequest } from '@/server/support/Deploys/DeployRequest';
import { phpRound } from '@/server/support/Integrations/cloud';
import { ExistingSites } from './ExistingSites';
import { TrafficSwitch } from './TrafficSwitch';

const toInt = (v: unknown): number => {
    const n = typeof v === 'number' ? v : Number.parseInt(String(v ?? 0), 10);
    return Number.isFinite(n) ? Math.trunc(n) : 0;
};
const toFloat = (v: unknown): number => {
    const n = typeof v === 'number' ? v : Number.parseFloat(String(v ?? 0));
    return Number.isFinite(n) ? n : 0;
};
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const values = (v: unknown): unknown[] => (Array.isArray(v) ? v : isRecord(v) ? Object.values(v) : []);

export interface SiteReport {
    range: string;
    step: number;
    from: number;
    to: number;
    hasData: boolean;
    summary: {
        requests: number;
        status: { '2xx': number; '3xx': number; '4xx': number; '5xx': number };
        errorRate: number | null;
        clientErrorRate: number | null;
        bytes: number;
        p50: number | null;
        p95: number | null;
        visitors: number;
    };
    series: { ts: number; requests: number | null; s2xx: number | null; s3xx: number | null; s4xx: number | null; s5xx: number | null; bytes: number | null; p50: number | null; p95: number | null; visitors: number | null }[];
    paths: { name: string; requests: number; share: number }[];
    referrers: { name: string; requests: number; share: number }[];
}

export interface SiteRow {
    site: string;
    kind: string;
    name: string;
    server: string;
    container: string | null;
    names: string[];
    logs: string[];
    shared: boolean;
    timed: boolean | null;
    catchAll: boolean;
    unlogged: string | null;
    url: string | null;
    requests: number;
    errors: number;
    clientErrors: number;
    visitors: number;
}

interface Slot {
    requests: number;
    s2xx: number;
    s3xx: number;
    s4xx: number;
    s5xx: number;
    bytes: number;
    visitors: number;
    p50_sum: number;
    p50_weight: number;
    p95_sum: number;
    p95_weight: number;
}

export class SiteTraffic {
    static readonly RANGES: Record<string, { window: number; step: number; source: number }> = {
        '1h': { window: 3600, step: 60, source: TrafficRollup.MINUTE },
        '24h': { window: 86400, step: 900, source: TrafficRollup.MINUTE },
        '7d': { window: 604800, step: 3600, source: TrafficRollup.HOUR },
        '30d': { window: 2592000, step: 21600, source: TrafficRollup.HOUR },
    };

    static readonly TOP = 10;

    /** What the app's page needs to show the tab, without the numbers. */
    static async state(machine: Machine, app: string, domains: unknown[]): Promise<{ site: string; domain: string | null; collecting: boolean; blocked: string | null }> {
        return {
            site: TrafficRollup.siteOf(app),
            domain: DeployRequest.plainDomains(domains.filter((d): d is string => typeof d === 'string'))[0] ?? null,
            collecting: await TrafficSwitch.on(machine),
            blocked: await TrafficSwitch.blocked(machine),
        };
    }

    /** The app's domains, as its last deploy had them. */
    static async domains(machine: Machine, app: string): Promise<string[]> {
        const { Deploys } = await import('@/server/mcp/tools/Deploy/Deploys');
        const job = await Deploys.lastDeploy(machine, app);
        const spec = (job?.command as Record<string, unknown> | null | undefined)?.job;
        const domains = isRecord(spec) ? spec.domains : undefined;

        return values(domains === undefined || domains === null ? [] : Array.isArray(domains) || isRecord(domains) ? domains : [domains]).filter((d): d is string => typeof d === 'string');
    }

    static async report(machine: Machine, app: string, range: string): Promise<SiteReport> {
        return SiteTraffic.reportSite(machine, TrafficRollup.siteOf(app), range);
    }

    /** The same report for a site by its key: an app's (siteOf) or a site of the machine's own web server. */
    static async reportSite(machine: Machine, site: string, range: string): Promise<SiteReport> {
        range = Object.hasOwn(SiteTraffic.RANGES, range) ? range : '24h';
        const { window, step, source } = SiteTraffic.RANGES[range];
        const at = now().getTimestamp();
        const first = Math.floor((at - window) / step) * step + step;

        // Ingest tolerates a machine clock a little ahead of ours. Only count buckets on the chart.
        const rows = await TrafficRollup.query().where('machine_id', machine.id).where('site', site).where('seconds', source).whereBetween('bucket', [first, at]).get();

        const slots = new Map<number, Slot>();
        for (const row of rows) {
            const bucket = toInt(row.bucket);
            const slot = bucket - (bucket % step);
            const s = slots.get(slot) ?? { requests: 0, s2xx: 0, s3xx: 0, s4xx: 0, s5xx: 0, bytes: 0, visitors: 0, p50_sum: 0, p50_weight: 0, p95_sum: 0, p95_weight: 0 };
            const requests = toInt(row.requests);
            s.requests += requests;
            s.s2xx += toInt(row.status_2xx);
            s.s3xx += toInt(row.status_3xx);
            s.s4xx += toInt(row.status_4xx);
            s.s5xx += toInt(row.status_5xx);
            s.bytes += toInt(row.bytes);
            s.visitors += toInt(row.visitors);
            const p50 = row.getAttribute('p50_ms');
            const p95 = row.getAttribute('p95_ms');
            if (p50 !== null && p50 !== undefined) {
                s.p50_sum += toFloat(p50) * requests;
                s.p50_weight += requests;
            }
            if (p95 !== null && p95 !== undefined) {
                s.p95_sum += toFloat(p95) * requests;
                s.p95_weight += requests;
            }
            slots.set(slot, s);
        }

        const weighted = (sum: number, weight: number): number | null => (weight > 0 ? phpRound(sum / weight, 1) : null);
        const series: SiteReport['series'] = [];
        let started = false;
        for (let ts = first; ts <= at; ts += step) {
            const row = slots.get(ts) ?? null;
            started = started || row !== null;
            // Before the first visit there's nothing to say; after it, a gap is a quiet spell.
            const count = (key: keyof Slot): number | null => (row !== null ? row[key] : started ? 0 : null);
            series.push({
                ts,
                requests: count('requests'),
                s2xx: count('s2xx'),
                s3xx: count('s3xx'),
                s4xx: count('s4xx'),
                s5xx: count('s5xx'),
                bytes: count('bytes'),
                p50: row === null ? null : weighted(row.p50_sum, row.p50_weight),
                p95: row === null ? null : weighted(row.p95_sum, row.p95_weight),
                visitors: count('visitors'),
            });
        }

        const totals = TrafficRollup.combine(rows, SiteTraffic.TOP);
        const requests = totals.requests;
        const share = (pairs: [string, number][]): SiteReport['paths'] =>
            pairs.map(([name, count]) => ({ name, requests: count, share: requests > 0 ? phpRound(Math.min(1, count / requests), 4) : 0.0 }));

        return {
            range,
            step,
            from: first,
            to: at,
            hasData: slots.size > 0,
            summary: {
                requests,
                status: { '2xx': totals.status_2xx, '3xx': totals.status_3xx, '4xx': totals.status_4xx, '5xx': totals.status_5xx },
                errorRate: requests > 0 ? phpRound(totals.status_5xx / requests, 4) : null,
                clientErrorRate: requests > 0 ? phpRound(totals.status_4xx / requests, 4) : null,
                bytes: totals.bytes,
                p50: totals.p50_ms === null ? null : phpRound(totals.p50_ms, 1),
                p95: totals.p95_ms === null ? null : phpRound(totals.p95_ms, 1),
                visitors: totals.visitors,
            },
            series,
            paths: share(totals.paths as [string, number][]),
            referrers: share(totals.referrers as [string, number][]),
        };
    }

    /** Each site's last 24 hours on the machine, by site key: requests, client and server errors and visitors. */
    static async lastDay(machine: Machine): Promise<Record<string, { requests: number; errors: number; clientErrors: number; visitors: number }>> {
        const from = Math.floor((now().getTimestamp() - 86400) / 60) * 60 + 60;
        // Added up by the database: a busy machine has tens of thousands of these minutes a day.
        const rows = await TrafficRollup.query()
            .where('machine_id', machine.id)
            .where('seconds', TrafficRollup.MINUTE)
            .where('bucket', '>=', from)
            .select('site', sql`sum(requests) as requests`, sql`sum(status_5xx) as status_5xx`, sql`sum(status_4xx) as status_4xx`, sql`sum(visitors) as visitors`)
            .groupBy('site')
            .get();
        const out: Record<string, { requests: number; errors: number; clientErrors: number; visitors: number }> = {};
        for (const row of rows) {
            out[String(row.site)] = { requests: toInt(row.requests), errors: toInt(row.status_5xx), clientErrors: toInt(row.status_4xx), visitors: toInt(row.visitors) };
        }

        return out;
    }

    /**
     * Every site the machine counts, ServerOS's apps and the sites of its own web server, with
     * their last 24 hours: what the machine's traffic table and list_site_traffic show.
     */
    static async sites(machine: Machine): Promise<SiteRow[]> {
        const numbers = await SiteTraffic.lastDay(machine);
        const zero = { requests: 0, errors: 0, clientErrors: 0, visitors: 0 };
        const rows: SiteRow[] = [];

        const apps = new Set<string>();
        for (const service of values(machine.inventory?.services)) {
            const match = isRecord(service) ? /^\/?serveros-(.+)-[0-9a-f]{12}(?:-b)?$/.exec(String(service.name ?? '')) : null;
            if (match) apps.add(match[1]);
        }
        for (const app of apps) {
            const domains = DeployRequest.plainDomains(await SiteTraffic.domains(machine, app));
            const site = TrafficRollup.siteOf(app);
            if (domains.length === 0 && !Object.hasOwn(numbers, site)) continue;
            rows.push({
                site,
                kind: 'app',
                name: app,
                server: 'ServerOS',
                container: null,
                names: domains,
                logs: [],
                shared: false,
                timed: true,
                catchAll: false,
                unlogged: null,
                url: `/machines/${machine.id}/services/app:${app}/traffic`,
                ...(numbers[site] ?? zero),
            });
        }

        if (ExistingSites.available(machine)) {
            for (const site of ExistingSites.all(machine)) {
                rows.push({
                    site: site.site,
                    kind: 'existing',
                    name: ExistingSites.label(site),
                    server: ExistingSites.SERVERS[site.server],
                    container: site.container,
                    names: site.names,
                    logs: site.logs,
                    shared: site.shared,
                    timed: site.timed,
                    catchAll: site.catchAll,
                    unlogged: site.unlogged,
                    url: ExistingSites.url(machine, site),
                    ...(numbers[site.site] ?? zero),
                });
            }
        }

        // Busiest first; sites with no log after the ones counted.
        const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
        rows.sort((a, b) => Number(a.unlogged !== null) - Number(b.unlogged !== null) || b.requests - a.requests || cmp(a.name, b.name));

        return rows;
    }
}
