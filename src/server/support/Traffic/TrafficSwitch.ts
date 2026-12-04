/**
 * App\Support\Traffic\TrafficSwitch (app/Support/Traffic/TrafficSwitch.php): whether a machine's
 * daemon counts visits to its sites from the proxy's access logs. Off by default. The daemon
 * does it (its `traffic` job) and keeps the setting itself; the panel keeps what it asked for,
 * the job that asked, and what came back: {enabled, previous, job, sites, existing} on the
 * machine. on, blocked, props and job were ported by machines; set and finished by apps-deploy.
 */
import type { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { DaemonJobQueue } from '@/server/support/DaemonJobQueue';

const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);

export class TrafficSwitch {
    static readonly KIND = 'traffic';

    constructor(private readonly queue: DaemonJobQueue) {}

    static async make(): Promise<TrafficSwitch> {
        const { DaemonJobQueue: Queue } = await import('@/server/support/DaemonJobQueue');

        return new TrafficSwitch(Queue.make());
    }

    /**
     * Turns counting on or off on the machine. Returns the queued job.
     *
     * @throws RuntimeException when the machine can't take it now
     */
    async set(machine: Machine, user: User, enabled: boolean): Promise<DaemonJob> {
        const { RuntimeException } = await import('@/server/support/daemon/RuntimeException');
        const { __ } = await import('@/server/laravel/translator');
        const { Activity } = await import('@/server/models/Activity');
        let reason = await TrafficSwitch.blocked(machine);
        if (reason !== null) throw new RuntimeException(reason);
        reason = await this.queue.unavailable(machine);
        if (reason !== null) throw new RuntimeException(reason);
        const current = await TrafficSwitch.job(machine);
        if (current !== null && current.isActive() && !current.isStale()) {
            throw new RuntimeException(__('The last change is still being applied. Try again in a moment.'));
        }

        const previous = await TrafficSwitch.on(machine);
        const record = await this.queue.queue(machine, user, TrafficSwitch.KIND, { type: TrafficSwitch.KIND, enabled }, null, 120);
        const traffic = (machine.traffic ?? {}) as Record<string, unknown>;
        await machine
            .forceFill({ traffic: { enabled, previous, job: record.id, sites: traffic.sites ?? null, existing: traffic.existing ?? null } })
            .save();

        await Activity.record(machine.workspace_id, 'machine.traffic', machine.name, machine, user, { enabled });

        return record;
    }

    /** What the machine keeps once its traffic job has finished, or null when the job isn't the one that last changed it. */
    static async finished(machine: Machine, job: DaemonJob, state: string, result: Record<string, unknown> | null): Promise<Record<string, unknown> | null> {
        const traffic = (machine.traffic ?? {}) as Record<string, unknown>;
        if ((traffic.job ?? null) !== job.id) return null;
        const sites = isInt(traffic.sites) ? traffic.sites : null;
        const existing = isInt(traffic.existing) ? traffic.existing : null;

        if (state === 'succeeded') {
            const enabled = typeof result?.enabled === 'boolean' ? result.enabled : Boolean(traffic.enabled ?? false);

            return {
                enabled,
                previous: enabled,
                job: job.id,
                sites: isInt(result?.sites) ? Math.max(0, result.sites) : sites,
                // Daemons that count the machine's own sites say how many.
                existing: isInt(result?.existing) ? Math.max(0, result.existing) : existing,
            };
        }

        const previous = Boolean(traffic.previous ?? false);

        return { enabled: previous, previous, job: job.id, sites, existing };
    }

    // ---- Ported by machines (the machine settings page reads props()): on, blocked, props, job.

    /** Whether the machine counts traffic now, as far as the panel knows. */
    static async on(machine: Machine): Promise<boolean> {
        const traffic = (machine.traffic ?? {}) as Record<string, unknown>;
        const job = await TrafficSwitch.job(machine);
        if (job !== null && job.isStale()) return Boolean(traffic.previous ?? false);

        return Boolean(traffic.enabled ?? false);
    }

    /** Why the machine can't count traffic, or null when it can. */
    static async blocked(machine: Machine): Promise<string | null> {
        const { DaemonJobQueue } = await import('@/server/support/DaemonJobQueue');
        const { config } = await import('@/server/laravel/config');
        const { __ } = await import('@/server/laravel/translator');
        if (!DaemonJobQueue.canCollectTraffic(machine)) {
            return __('Update the ServerOS daemon on :name to :version or later to count traffic.', { name: machine.name, version: 'v' + String(config('daemon.traffic_since') ?? '') });
        }
        if (machine.proxy === 'none' && !DaemonJobQueue.canCountExistingSites(machine)) {
            return __('No proxy serves sites on :name, so there are no visits to count.', { name: machine.name });
        }

        return null;
    }

    /** What the machine's settings show. */
    static async props(machine: Machine): Promise<{ enabled: boolean; blocked: string | null; proxy: string | null; sites: number | null; existing: number | null; changing: string | null; error: string | null }> {
        const { DaemonJobQueue } = await import('@/server/support/DaemonJobQueue');
        const { ExistingSites } = await import('./ExistingSites');
        const { Machine: MachineModel } = await import('@/server/models/Machine');
        const { __ } = await import('@/server/laravel/translator');
        const job = await TrafficSwitch.job(machine);
        const failed = job !== null && (TrafficSwitch.FAILED.includes(job.state) || job.isStale());
        const traffic = (machine.traffic ?? {}) as Record<string, unknown>;
        const proxies = MachineModel.PROXIES as Record<string, string>;
        const int = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) ? v : null);
        const error = job?.error as Record<string, unknown> | null | undefined;

        return {
            enabled: await TrafficSwitch.on(machine),
            blocked: await TrafficSwitch.blocked(machine),
            proxy: proxies[machine.proxy ?? ''] ?? null,
            sites: int(traffic.sites),
            // The sites of the machine's own web server it counts too, when its daemon does.
            existing: DaemonJobQueue.canCountExistingSites(machine) ? (int(traffic.existing) ?? ExistingSites.all(machine).length) : null,
            changing: job !== null && job.isActive() && !job.isStale() ? job.id : null,
            error: failed
                ? error !== null && typeof error === 'object' && typeof error.message === 'string' && error.message !== ''
                    ? error.message
                    : __('The machine didn’t answer. Try again once it’s online.')
                : null,
        };
    }

    private static readonly FAILED = ['failed', 'refused', 'timed_out', 'cancelled'];

    private static async job(machine: Machine): Promise<DaemonJob | null> {
        const id = ((machine.traffic ?? {}) as Record<string, unknown>).job;
        if (typeof id !== 'string') return null;
        const { DaemonJob: Jobs } = await import('@/server/models/DaemonJob');

        return Jobs.query().where('machine_id', machine.id).find(id);
    }
}
