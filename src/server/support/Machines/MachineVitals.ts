/**
 * App\Support\Machines\MachineVitals (app/Support/Machines/MachineVitals.php): turns a
 * telemetry batch into history rows (network bytes per reading, from the daemon's
 * running counters) and the machine's latest vitals.
 */
import type { Machine } from '@/server/models/Machine';
import type { MachineReading } from '@/server/models/MachineSample';

/** One machine reading from the daemon (DaemonGatewayController::machineReading). */
export interface Reading {
    ts: number;
    cpu: number | null;
    mem: number | null;
    disk: number | null;
    load: [number, number, number] | null;
    processes: number | null;
    rxBytes: number | null;
    txBytes: number | null;
}

type Way = 'rx' | 'tx';

/** PHP (int) round($x). */
function roundInt(x: number): number {
    return Math.trunc(Math.sign(x) * Math.round(Math.abs(x)));
}

export class MachineVitals {
    static readonly RATE_GAP = 300;

    private changesMade: Record<string, number | null> = {};

    private constructor(
        private at: number | null,
        private counters: Record<Way, number | null>,
    ) {}

    static of(machine: Machine): MachineVitals {
        return new MachineVitals(machine.telemetry_ts ?? null, { rx: machine.net_rx_bytes ?? null, tx: machine.net_tx_bytes ?? null });
    }

    count(readings: Reading[]): MachineReading[] {
        const sorted = [...readings].sort((a, b) => a.ts - b.ts);
        const from = this.at;
        const moved: Record<Way, number | null> = { rx: 0, tx: 0 };
        let newest: Reading | null = null;
        const counted: MachineReading[] = [];

        for (const reading of sorted) {
            const bytes: Record<Way, number | null> = { rx: null, tx: null };
            if (this.at === null || reading.ts >= this.at) {
                for (const [way, current] of [['rx', reading.rxBytes], ['tx', reading.txBytes]] as [Way, number | null][]) {
                    const before = this.counters[way];
                    bytes[way] = before === null || current === null || current < before ? null : current - before;
                    moved[way] = bytes[way] === null || moved[way] === null ? null : moved[way] + bytes[way];
                    this.counters[way] = current;
                }
                this.at = reading.ts;
                newest = reading;
            }

            counted.push({
                ts: reading.ts,
                cpu: reading.cpu,
                mem: reading.mem,
                disk: reading.disk,
                load: reading.load,
                processes: reading.processes,
                rx: bytes.rx,
                tx: bytes.tx,
            });
        }

        if (newest !== null) {
            this.changesMade = {
                ...this.changesMade,
                load_1: newest.load?.[0] ?? null,
                load_5: newest.load?.[1] ?? null,
                load_15: newest.load?.[2] ?? null,
                processes: newest.processes,
                net_rx_bytes: this.counters.rx,
                net_tx_bytes: this.counters.tx,
                telemetry_ts: this.at,
            };
            const gap = from === null ? null : newest.ts - from;
            if (gap !== 0) {
                const rate = (b: number | null) => (b === null || gap === null || gap > MachineVitals.RATE_GAP ? null : roundInt(b / gap));
                this.changesMade.net_rx_rate = rate(moved.rx);
                this.changesMade.net_tx_rate = rate(moved.tx);
            }
        }

        return counted;
    }

    changes(): Record<string, number | null> {
        return this.changesMade;
    }
}
