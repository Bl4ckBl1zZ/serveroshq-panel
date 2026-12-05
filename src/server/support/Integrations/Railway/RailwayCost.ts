/**
 * What a Railway workspace's services have cost this billing period, from its usage and
 * RailwayPrices: three requests a workspace (usage, the end-of-period estimate, the bill so
 * far). The bill is billing data only a workspace admin's token can read; without it the
 * current total and period are null and the rest still comes.
 *
 *   const read = await RailwayCost.read(client, 'ws-1');
 *   RailwayCost.perService(read.usage, [{ key: 1, projectId, environmentId, serviceId }]);   // Map { 1 => 7.5 }
 */
import { isRow, rows } from '../cloud';
import { IntegrationFailed } from '../IntegrationFailed';
import type { RailwayClient } from './RailwayClient';
import { RailwayBilling, RailwayEstimatedUsage, RailwayUsage } from './RailwayQueries';
import { RailwayPrices } from './RailwayPrices';

export interface RailwayPeriod {
    start: string;
    end: string;
}

export interface RailwayUsageEntry {
    projectId: string;
    /** Null when Railway didn't tag it with an environment. */
    environmentId: string | null;
    /** Null for usage that isn't a service's. */
    serviceId: string | null;
    measurement: string;
    value: number;
}

export interface RailwayWorkspaceUsage {
    usage: RailwayUsageEntry[];
    /** Dollars each project is expected to cost by the end of the period, or null when Railway wouldn't say. */
    estimates: Record<string, number> | null;
    /** Dollars billed so far, or null when the token can't read the bill. */
    current: number | null;
    period: RailwayPeriod | null;
}

/** A service as RailwayCost matches it: the key is whatever the caller needs back. */
export interface RailwayCostTarget<K> {
    key: K;
    projectId: string;
    environmentId: string;
    serviceId: string;
}

const text = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);

const number = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0);

export class RailwayCost {
    /** The workspace's usage, estimate and bill. Usage is needed; the other two are null when Railway won't give them. @throws IntegrationFailed */
    static async read(client: RailwayClient, workspaceId: string): Promise<RailwayWorkspaceUsage> {
        const usage = rows((await client.query(RailwayUsage, { workspaceId })).usage).flatMap((entry): RailwayUsageEntry[] => {
            const tags = isRow(entry.tags) ? entry.tags : {};
            const projectId = text(tags.projectId);

            return projectId === null
                ? []
                : [{ projectId, environmentId: text(tags.environmentId), serviceId: text(tags.serviceId), measurement: String(entry.measurement ?? ''), value: number(entry.value) }];
        });

        const estimated = await RailwayCost.optional(async () => rows((await client.query(RailwayEstimatedUsage, { workspaceId })).estimatedUsage));
        const estimates: Record<string, number> | null = estimated === null ? null : {};
        for (const entry of estimated ?? []) {
            const projectId = text(entry.projectId);
            if (projectId !== null && estimates !== null) estimates[projectId] = (estimates[projectId] ?? 0) + RailwayPrices.dollars(String(entry.measurement ?? ''), number(entry.estimatedValue));
        }

        const customer = await RailwayCost.optional(async () => {
            const workspace = (await client.query(RailwayBilling, { workspaceId })).workspace;

            return isRow(workspace) && isRow(workspace.customer) ? workspace.customer : null;
        });
        const period = isRow(customer?.billingPeriod) ? customer.billingPeriod : null;
        const start = text(period?.start);
        const end = text(period?.end);

        return {
            usage,
            estimates: estimates === null ? null : Object.fromEntries(Object.entries(estimates).map(([id, dollars]) => [id, RailwayPrices.round(dollars)])),
            current: typeof customer?.currentUsage === 'number' && Number.isFinite(customer.currentUsage) ? RailwayPrices.round(customer.currentUsage) : null,
            period: start !== null && end !== null ? { start, end } : null,
        };
    }

    /**
     * Dollars each service has cost, by its project, environment and service. Usage Railway
     * sent without an environment goes to a service only when it's the one target with that
     * project and service; when several share them (the same service imported from two
     * environments) their cost is null rather than a guess. A service with no usage is 0.
     */
    static perService<K>(usage: RailwayUsageEntry[], targets: RailwayCostTarget<K>[]): Map<K, number | null> {
        const dollars = new Map<K, number | null>(targets.map((target) => [target.key, 0]));
        const add = (target: RailwayCostTarget<K>, amount: number): void => {
            const was = dollars.get(target.key);
            if (was !== null && was !== undefined) dollars.set(target.key, was + amount);
        };

        for (const entry of usage) {
            if (entry.serviceId === null) continue;
            const amount = RailwayPrices.dollars(entry.measurement, entry.value);
            const same = targets.filter((target) => target.projectId === entry.projectId && target.serviceId === entry.serviceId);
            if (entry.environmentId !== null) {
                for (const target of same) if (target.environmentId === entry.environmentId) add(target, amount);
            } else if (same.length === 1) {
                add(same[0], amount);
            } else {
                for (const target of same) dollars.set(target.key, null);
            }
        }

        return new Map([...dollars].map(([key, amount]) => [key, amount === null ? null : RailwayPrices.round(amount)]));
    }

    /** Dollars for a list of usage, rounded. */
    static total(usage: { measurement: string; value: number }[]): number {
        return RailwayPrices.round(usage.reduce((sum, entry) => sum + RailwayPrices.dollars(entry.measurement, entry.value), 0));
    }

    /** The answer, or null when Railway turned this one request down. A rate limit or a refused token still stops the read. */
    private static async optional<T>(read: () => Promise<T>): Promise<T | null> {
        try {
            return await read();
        } catch (e) {
            if (!(e instanceof IntegrationFailed) || e.reason === IntegrationFailed.RATE_LIMITED || e.refusedCredentials()) throw e;

            return null;
        }
    }
}
