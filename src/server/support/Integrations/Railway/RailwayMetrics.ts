/**
 * A Railway service's CPU, memory, disk and network, from Railway's metrics: the latest
 * reading the sync keeps (latest()), and the history the service page charts (history()).
 * CPU is in vCPUs, memory and the volume in GB, network in GB per sample (public traffic
 * only). Railway keeps 30 days.
 *
 * A history is one request for one service in one environment, at the sample rate Railway's
 * own dashboard uses for the range, kept for a minute per service and range (plain arrays).
 *
 *   const { points } = await RailwayMetrics.make().history(integration, row, '24h');
 *   points[0]   // { ts: 1796500800, cpu: 0.12, cpuLimit: 8, memoryGb: 0.4, ... }
 */
import { Cache } from '@/server/laravel/cache';
import { Carbon } from '@/server/laravel/carbon';
import { now } from '@/server/laravel/clock';
import { app } from '@/server/laravel/container';
import type { Integration } from '@/server/models/Integration';
import type { RailwayService } from '@/server/models/RailwayService';
import { isRow, type Row, rows } from '../cloud';
import { RailwayClient } from './RailwayClient';
import { RailwayServiceMetrics } from './RailwayQueries';

export type RailwayRange = '1h' | '6h' | '24h' | '7d' | '30d';

/** One reading of each measurement; null where Railway had none. */
export interface RailwayReading {
    cpu: number | null;
    cpuLimit: number | null;
    memoryGb: number | null;
    memoryLimitGb: number | null;
    diskGb: number | null;
    networkRxGb: number | null;
    networkTxGb: number | null;
}

/** What the sync keeps in `railway_services.metrics`: each measurement's newest value, and when the newest came. */
export interface RailwayLatest extends RailwayReading {
    at: string | null;
}

export interface RailwayPoint extends RailwayReading {
    /** Unix seconds. */
    ts: number;
}

export interface RailwayHistory {
    range: RailwayRange;
    points: RailwayPoint[];
}

/** Railway's measurement → the reading's key. */
const FIELDS: Readonly<Record<string, keyof RailwayReading>> = {
    CPU_USAGE: 'cpu',
    CPU_LIMIT: 'cpuLimit',
    MEMORY_USAGE_GB: 'memoryGb',
    MEMORY_LIMIT_GB: 'memoryLimitGb',
    DISK_USAGE_GB: 'diskGb',
    NETWORK_RX_GB: 'networkRxGb',
    NETWORK_TX_GB: 'networkTxGb',
};

const empty = (): RailwayReading => ({ cpu: null, cpuLimit: null, memoryGb: null, memoryLimitGb: null, diskGb: null, networkRxGb: null, networkTxGb: null });

export class RailwayMetrics {
    static readonly KEY = 'App\\Support\\Integrations\\Railway\\RailwayMetrics';

    /** Seconds a history is kept. */
    static readonly TTL = 60;

    /** Each range's length and the sample rate Railway's dashboard uses for it, in seconds. */
    static readonly RANGES: Readonly<Record<RailwayRange, { seconds: number; sampleRate: number }>> = {
        '1h': { seconds: 3_600, sampleRate: 30 },
        '6h': { seconds: 21_600, sampleRate: 60 },
        '24h': { seconds: 86_400, sampleRate: 240 },
        '7d': { seconds: 604_800, sampleRate: 3_600 },
        '30d': { seconds: 2_592_000, sampleRate: 14_400 },
    };

    static make(): RailwayMetrics {
        return app.bound(RailwayMetrics.KEY) ? app.make<RailwayMetrics>(RailwayMetrics.KEY) : new RailwayMetrics();
    }

    static isRange(value: unknown): value is RailwayRange {
        return typeof value === 'string' && Object.hasOwn(RailwayMetrics.RANGES, value);
    }

    static cacheKey(integration: Integration, row: RailwayService, range: RailwayRange): string {
        return `integrations:${integration.id}:railway-metrics:${row.id}:${range}`;
    }

    /** The service's samples over the range, oldest first. @throws IntegrationFailed */
    async history(integration: Integration, row: RailwayService, range: RailwayRange): Promise<RailwayHistory> {
        const { seconds, sampleRate } = RailwayMetrics.RANGES[range];

        return Cache.remember<RailwayHistory>(RailwayMetrics.cacheKey(integration, row, range), RailwayMetrics.TTL, async () => {
            const end = now();
            const data = await new RailwayClient(integration.credential('token')).query(RailwayServiceMetrics, {
                projectId: row.project_id,
                environmentId: row.environment_id,
                serviceId: row.service_id,
                startDate: end.subSeconds(seconds).toIso8601ZuluString(),
                endDate: end.toIso8601ZuluString(),
                sampleRateSeconds: sampleRate,
            });

            return { range, points: RailwayMetrics.points(rows(data.metrics), row.service_id) };
        });
    }

    /** One service's samples from a RailwayServiceMetrics answer, one point per time, oldest first. */
    static points(results: Row[], serviceId: string): RailwayPoint[] {
        const byTs = new Map<number, RailwayPoint>();
        for (const [field, ts, value] of RailwayMetrics.samples(results, serviceId)) {
            let point = byTs.get(ts);
            if (point === undefined) {
                point = { ts, ...empty() };
                byTs.set(ts, point);
            }
            point[field] = value;
        }

        return [...byTs.values()].sort((a, b) => a.ts - b.ts);
    }

    /** One service's newest value of each measurement, and when the newest of them was taken. */
    static latest(results: Row[], serviceId: string): RailwayLatest {
        const reading = empty();
        const taken: Partial<Record<keyof RailwayReading, number>> = {};
        let newest: number | null = null;
        for (const [field, ts, value] of RailwayMetrics.samples(results, serviceId)) {
            if ((taken[field] ?? -Infinity) > ts) continue;
            taken[field] = ts;
            reading[field] = value;
            newest = Math.max(newest ?? ts, ts);
        }

        return { ...reading, at: newest === null ? null : new Carbon(newest * 1000).toIso8601String() };
    }

    /** [field, ts, value] for each of the service's samples Railway sent, in any order. */
    private static *samples(results: Row[], serviceId: string): Generator<[keyof RailwayReading, number, number]> {
        for (const result of results) {
            const field = FIELDS[String(result.measurement ?? '')];
            const tags = isRow(result.tags) ? result.tags : {};
            if (field === undefined || (typeof tags.serviceId === 'string' && tags.serviceId !== serviceId)) continue;
            for (const sample of rows(result.values)) {
                const ts = Number(sample.ts);
                const value = Number(sample.value);
                if (sample.ts !== null && sample.value !== null && Number.isFinite(ts) && Number.isFinite(value)) yield [field, Math.trunc(ts), value];
            }
        }
    }
}
