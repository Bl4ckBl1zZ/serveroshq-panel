/**
 * App\Models\MachineSample (app/Models/MachineSample.php), table `machine_samples`.
 *
 * A machine's readings folded into one row per minute (`ts` is the minute's unix
 * second): means for cpu, memory and load, peaks for *_max and disk, totals for traffic.
 */
import { Model } from '@/server/orm/Model';
import { sql } from 'kysely';
import { Carbon } from '@/server/laravel/carbon';
import { now } from '@/server/laravel/clock';
import type { Machine } from './Machine';

/** PHP round(): half away from zero, after pre-rounding to 15 significant digits. */
function phpRound(value: number, precision = 0): number {
    const f = 10 ** precision;
    const scaled = Number((value * f).toPrecision(15));
    return (Math.sign(scaled) * Math.round(Math.abs(scaled))) / f;
}

/** One reading as the daemon reports it (telemetry envelopes). */
export interface MachineReading {
    ts: number;
    cpu: number | null;
    mem: number | null;
    disk: number | null;
    load?: [number, number, number] | null;
    processes?: number | null;
    rx?: number | null;
    tx?: number | null;
}

export interface MachineHistoryPoint {
    ts: number;
    cpu: number | null;
    cpuMax: number | null;
    mem: number | null;
    memMax: number | null;
    disk: number | null;
}

type Num = number | null;

/** PHP (int) on a database value. */
const phpInt = (v: unknown): number => {
    if (typeof v === 'number') return Math.trunc(v);
    const m = /^\s*[+-]?\d+/.exec(String(v ?? ''));
    return m ? Number(m[0]) : 0;
};

export interface MachineSampleAttributes {
    id: number;
    machine_id: number;
    ts: number;
    samples: number;
    cpu: number | null;
    cpu_max: number | null;
    mem_used: number | null;
    mem_max: number | null;
    disk_percent: number | null;
    load_1: number | null;
    load_5: number | null;
    load_15: number | null;
    processes: number | null;
    /** bytes received in the minute, from the interface counters */
    net_rx: number | null;
    /** bytes sent in the minute */
    net_tx: number | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface MachineSample extends MachineSampleAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class MachineSample extends Model {
    static override table = 'machine_samples';
    static override phpClass = 'App\\Models\\MachineSample';
    static override timestamps = false;
    static override guarded = [];

    static readonly KEEP_DAYS = 30;
    static readonly MAX_POINTS = 120;

    static async record(machine: Machine, readings: MachineReading[]): Promise<void> {
        const oldest = now().subDays(MachineSample.KEEP_DAYS).getTimestamp();

        for (const reading of readings) {
            if (reading.ts < oldest) continue;

            const sample = await MachineSample.query().firstOrNew({
                machine_id: machine.id,
                ts: Math.trunc(reading.ts / 60) * 60,
            });
            const count = Number(sample.samples ?? 0);
            const mean = (current: Num | undefined, next: Num | undefined): Num => {
                if (next === null || next === undefined) return current ?? null;
                if (current === null || current === undefined) return next;
                return (current * count + next) / (count + 1);
            };
            const peak = (current: Num | undefined, next: Num | undefined): Num =>
                current === null || current === undefined || next === null || next === undefined ? (current ?? next ?? null) : Math.max(current, next);
            const total = (current: Num | undefined, next: Num | undefined): Num => (next === null || next === undefined ? (current ?? null) : (current ?? 0) + next);
            const load = reading.load ?? null;
            const mem = mean(sample.mem_used, reading.mem);

            await sample
                .fill({
                    samples: Math.min(65535, count + 1),
                    cpu: mean(sample.cpu, reading.cpu),
                    cpu_max: peak(sample.cpu_max, reading.cpu),
                    mem_used: mem === null ? null : phpRound(mem),
                    mem_max: peak(sample.mem_max, reading.mem),
                    disk_percent: peak(sample.disk_percent, reading.disk),
                    load_1: mean(sample.load_1, load?.[0] ?? null),
                    load_5: mean(sample.load_5, load?.[1] ?? null),
                    load_15: mean(sample.load_15, load?.[2] ?? null),
                    processes: reading.processes ?? sample.processes ?? null,
                    net_rx: total(sample.net_rx, reading.rx ?? null),
                    net_tx: total(sample.net_tx, reading.tx ?? null),
                })
                .save();
        }
    }

    static async monthTraffic(machine: Machine): Promise<{ received: number; sent: number; since: string | null } | null> {
        const start = now().startOfMonth().getTimestamp();
        const counted = () => MachineSample.query().where('machine_id', machine.id).whereNotNull('net_rx');
        const month = await counted().where('ts', '>=', start).select(sql`sum(net_rx) as received, sum(net_tx) as sent, min(ts) as first_ts`).first();
        const first = month?.getAttribute('first_ts') ?? null;
        if (month === null || first === null) return null;

        return {
            received: phpInt(month.getAttribute('received')),
            sent: phpInt(month.getAttribute('sent')),
            since: (await counted().where('ts', '<', start).exists()) ? null : Carbon.createFromTimestamp(phpInt(first)).toIso8601String(),
        };
    }

    static async history(machine: Machine, window: number): Promise<MachineHistoryPoint[]> {
        const bucket = Math.max(60, Math.trunc(Math.ceil(window / MachineSample.MAX_POINTS / 60) * 60));
        const nowTs = now().getTimestamp();
        const first = Math.trunc((nowTs - window) / bucket) * bucket + bucket;

        const found = await MachineSample.query()
            .where('machine_id', machine.id)
            .where('ts', '>=', first)
            .select(sql`ts - (ts % ${bucket}) as bucket`, sql`avg(cpu) as cpu, max(cpu_max) as cpu_max, avg(mem_used) as mem_used, max(mem_max) as mem_max, max(disk_percent) as disk_percent`)
            .groupBy('bucket')
            .get();
        const rows = new Map(found.map((row) => [phpInt(row.getAttribute('bucket')), row]));

        const number = (value: unknown, precision: number) => (value === null || value === undefined ? null : phpRound(Number(value), precision));
        const int = (value: unknown) => (value === null || value === undefined ? null : phpInt(value));

        const points: MachineHistoryPoint[] = [];
        for (let ts = first; ts <= nowTs; ts += bucket) {
            const row = rows.get(ts);
            points.push({
                ts,
                cpu: number(row?.getAttribute('cpu'), 2),
                cpuMax: number(row?.getAttribute('cpu_max'), 2),
                mem: int(row?.getAttribute('mem_used')),
                memMax: int(row?.getAttribute('mem_max')),
                disk: int(row?.getAttribute('disk_percent')),
            });
        }

        return points;
    }
}
