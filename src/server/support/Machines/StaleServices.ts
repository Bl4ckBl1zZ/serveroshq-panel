/**
 * App\Support\Machines\StaleServices (app/Support/Machines/StaleServices.php):
 * services that still run files an update replaced. Restarting them applies
 * the update without a reboot; only a newer kernel or microcode needs one.
 * The daemon finds them (`restarts` on every package report) and restarts
 * them with a restart_stale job.
 */
import { boolval, intval } from '@/server/laravel/php';
import type { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';

type Bag = Record<string, unknown>;

export interface StaleService {
    unit: string;
    processes: number;
    files: string[];
    disruptive: boolean;
}

/** What still runs files an update replaced, as kept on the machine (`machines.restarts`). */
export interface MachineRestarts {
    services: StaleService[];
    systemd: boolean;
    reboot: { kind: string; detail: string }[];
    later: string[];
    kernel: string | null;
    newestKernel: string | null;
}

export interface StaleServicesJob {
    type: string;
    units: string[];
    systemd: boolean;
}

const isBag = (v: unknown): v is Bag => v !== null && typeof v === 'object';
const values = (v: unknown): unknown[] => (Array.isArray(v) ? v : isBag(v) ? Object.values(v) : []);

/** mb_substr($s, 0, $max). */
function cut(s: string, max: number): string {
    return Array.from(s).slice(0, max).join('');
}

export class StaleServices {
    static readonly phpClass = 'App\\Support\\Machines\\StaleServices';

    static readonly KIND = 'restart_stale';

    static readonly TIMEOUT = 900;

    static readonly UNIT_PATTERN = /^[A-Za-z0-9@._:\\-]{1,248}\.service$/;

    /** UNIT_PATTERN as PHP writes it, for `regex:` validation rules. */
    static readonly UNIT_PATTERN_PCRE = '/^[A-Za-z0-9@._:\\\\-]{1,248}\\.service$/';

    /**
     * The daemon's `restarts`, checked and trimmed for keeping, or null when
     * it didn't send any (a daemon from before this).
     */
    static fromResult(result: Bag): MachineRestarts | null {
        const restarts = result.restarts ?? null;
        if (!isBag(restarts) || !isBag(restarts.services ?? null) || !isBag(restarts.reboot ?? null)) {
            return null;
        }

        const services: StaleService[] = [];
        for (const service of values(restarts.services).slice(0, 200)) {
            if (!isBag(service) || typeof service.unit !== 'string' || !StaleServices.UNIT_PATTERN.test(service.unit)) {
                continue;
            }
            services.push({
                unit: service.unit,
                processes: Math.max(1, intval(service.processes ?? 1)),
                files: values(isBag(service.files) ? service.files : [])
                    .filter((f): f is string => typeof f === 'string')
                    .slice(0, 5)
                    .map((f) => cut(f, 300)),
                disruptive: boolval(service.disruptive ?? false),
            });
        }

        const reboot: { kind: string; detail: string }[] = [];
        for (const reason of values(restarts.reboot).slice(0, 20)) {
            if (isBag(reason) && typeof reason.kind === 'string' && typeof reason.detail === 'string') {
                reboot.push({ kind: cut(reason.kind, 40), detail: cut(reason.detail, 200) });
            }
        }

        const text = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? cut(value, 120) : null);

        return {
            services,
            systemd: boolval(restarts.systemd ?? false),
            reboot,
            later: values(isBag(restarts.later) ? restarts.later : [])
                .slice(0, 50)
                .filter((u): u is string => typeof u === 'string' && StaleServices.UNIT_PATTERN.test(u)),
            kernel: text(restarts.kernel ?? null),
            newestKernel: text(restarts.newest_kernel ?? null),
        };
    }

    /**
     * The job that restarts what's stale. Services that stop everything
     * they run (Docker) only when named.
     */
    static job(machine: Machine, include: string[] = []): StaleServicesJob | null {
        const restarts = machine.restarts;
        if (restarts == null) {
            return null;
        }

        const units = restarts.services.filter((s) => !s.disruptive || include.includes(s.unit)).map((s) => s.unit);
        if (units.length === 0 && !restarts.systemd) {
            return null;
        }

        return { type: StaleServices.KIND, units, systemd: restarts.systemd };
    }

    /** How many the restart button would restart (systemd counts as one). */
    static count(machine: Machine): number {
        const job = StaleServices.job(machine);

        return job === null ? 0 : job.units.length + (job.systemd ? 1 : 0);
    }

    /** A finished restart, also one that failed part way: keep what the daemon found afterwards. */
    static async ingest(job: DaemonJob): Promise<void> {
        if (job.kind !== StaleServices.KIND || !['succeeded', 'failed'].includes(job.state) || !isBag(job.result)) {
            return;
        }
        const restarts = StaleServices.fromResult(job.result);
        if (restarts !== null) {
            const machine = await job.related<Machine>('machine');
            await machine?.forceFill({ restarts }).save();
        }
    }
}
