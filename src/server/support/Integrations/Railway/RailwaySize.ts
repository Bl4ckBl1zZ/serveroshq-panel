/**
 * A Railway service's size as people read it, for the resize's toast and its Activity line.
 * Only the parts given are named, in the order CPU, memory, replicas.
 *
 *   RailwaySize.label({ vcpus: 2, memoryGb: 4 })   // '2 vCPU and 4 GB'
 *   RailwaySize.label({ replicas: 3 })             // '3 replicas'
 */
import { __, transChoice } from '@/server/laravel/translator';

/** Any of CPU (vCPUs), memory (GB) and replicas. */
export interface RailwaySizeParts {
    vcpus?: number | null;
    memoryGb?: number | null;
    replicas?: number | null;
}

export const RailwaySize = {
    label(size: RailwaySizeParts): string {
        const parts: string[] = [];
        if (typeof size.vcpus === 'number') parts.push(__(':count vCPU', { count: RailwaySize.number(size.vcpus) }));
        if (typeof size.memoryGb === 'number') parts.push(__(':size GB', { size: RailwaySize.number(size.memoryGb) }));
        if (typeof size.replicas === 'number') parts.push(transChoice(':count replica|:count replicas', size.replicas, { count: size.replicas }));
        if (parts.length < 2) return parts.join('');

        return __(':items and :last', { items: parts.slice(0, -1).join(', '), last: parts[parts.length - 1] });
    },

    /** Up to two decimals, without trailing zeros: 0.5, 2, 1.25. */
    number(value: number): string {
        return String(Math.round(value * 100) / 100);
    },

    /** The size from Activity meta (`vcpus`, `memory_gb`, `replicas`). */
    fromMeta(value: unknown): RailwaySizeParts {
        const meta = value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {};
        const n = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

        return { vcpus: n(meta.vcpus), memoryGb: n(meta.memory_gb), replicas: n(meta.replicas) };
    },

    /** The size as Activity meta keeps it: snake case, only the parts given. */
    toMeta(size: RailwaySizeParts): Record<string, number | null> {
        const meta: Record<string, number | null> = {};
        if (size.vcpus !== undefined) meta.vcpus = size.vcpus;
        if (size.memoryGb !== undefined) meta.memory_gb = size.memoryGb;
        if (size.replicas !== undefined) meta.replicas = size.replicas;

        return meta;
    },
};
