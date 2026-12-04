/**
 * App\Support\Machines\PackageHolds (app/Support/Machines/PackageHolds.php): holding
 * packages back from updates (apt-mark hold, dnf versionlock) on several machines.
 */
import { Activity } from '@/server/models/Activity';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';

export class PackageHolds {
    static readonly phpClass = 'App\\Support\\Machines\\PackageHolds';

    constructor(private readonly queue: DaemonJobQueue = DaemonJobQueue.make()) {}

    async apply(
        workspace: Workspace,
        by: User,
        machines: Iterable<Machine>,
        packages: string[],
        hold: boolean,
    ): Promise<{ queued: { machineId: number; machine: string; jobId: string }[]; skipped: { machineId: number; machine: string; reason: string }[] }> {
        const queued: { machineId: number; machine: string; jobId: string }[] = [];
        const skipped: { machineId: number; machine: string; reason: string }[] = [];
        for (const machine of machines) {
            let reason: string | null = await this.queue.unavailable(machine);
            if (reason === null && !DaemonJobQueue.canInstallVersions(machine)) {
                reason = 'Its daemon is too old to hold packages. Update it first with “sudo serverosd update”.';
            }
            if (reason === null) {
                try {
                    const job = await this.queue.queue(machine, by, 'package_hold', { type: 'package_hold', packages, hold }, null, 120);
                    queued.push({ machineId: machine.id, machine: machine.name, jobId: job.id });
                    continue;
                } catch (e) {
                    if (!(e instanceof RuntimeException)) throw e;
                    reason = e.message;
                }
            }
            skipped.push({ machineId: machine.id, machine: machine.name, reason });
        }

        if (queued.length > 0) {
            await Activity.record(
                workspace,
                hold ? 'updates.hold' : 'updates.unhold',
                packages.slice(0, 5).join(', ') + (packages.length > 5 ? ` and ${packages.length - 5} more` : ''),
                null,
                by,
                { packages: packages.length, machines: queued.length },
            );
        }

        return { queued, skipped };
    }
}
