/**
 * What Railway charges for what a service uses, to turn its usage (RailwayUsage,
 * RailwayEstimatedUsage) into dollars. From https://railway.com/pricing, read on 2026-12-05:
 * memory $10 per GB a month, CPU $20 per vCPU a month, volumes $0.15 per GB a month, egress
 * $0.05 per GB. Backups are priced like volumes. Railway's month is 30 days (43,200 minutes),
 * the same constant its CLI divides by, and its usage comes in vCPU-minutes and GB-minutes
 * (egress in GB).
 *
 * These are usage prices, not the bill: plans include credits ($5 on Hobby, $20 on Pro) and
 * the plan fee is on top.
 *
 *   RailwayPrices.dollars('CPU_USAGE', 4320)   // 2 (a tenth of a vCPU for a month)
 */
export class RailwayPrices {
    static readonly MINUTES_IN_MONTH = 43_200;

    static readonly MEMORY_GB_MONTH = 10;

    static readonly CPU_VCPU_MONTH = 20;

    static readonly VOLUME_GB_MONTH = 0.15;

    static readonly BACKUP_GB_MONTH = 0.15;

    static readonly EGRESS_GB = 0.05;

    /** Dollars per unit of each measurement Railway's usage is counted in. */
    static readonly PER_UNIT: Readonly<Record<string, number>> = {
        CPU_USAGE: RailwayPrices.CPU_VCPU_MONTH / RailwayPrices.MINUTES_IN_MONTH,
        MEMORY_USAGE_GB: RailwayPrices.MEMORY_GB_MONTH / RailwayPrices.MINUTES_IN_MONTH,
        DISK_USAGE_GB: RailwayPrices.VOLUME_GB_MONTH / RailwayPrices.MINUTES_IN_MONTH,
        BACKUP_USAGE_GB: RailwayPrices.BACKUP_GB_MONTH / RailwayPrices.MINUTES_IN_MONTH,
        NETWORK_TX_GB: RailwayPrices.EGRESS_GB,
    };

    /** Dollars for `value` of a measurement, unrounded. A measurement Railway doesn't bill is 0. */
    static dollars(measurement: string, value: number): number {
        const price = RailwayPrices.PER_UNIT[measurement] ?? 0;

        return Number.isFinite(value) ? value * price : 0;
    }

    /** Dollars kept to four places, so sums of small amounts don't drift. */
    static round(amount: number): number {
        return Math.round(amount * 10_000) / 10_000;
    }
}
