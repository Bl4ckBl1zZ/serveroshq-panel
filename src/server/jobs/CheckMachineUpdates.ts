/**
 * App\Jobs\CheckMachineUpdates (ShouldQueue, one try): asks a machine's package manager
 * which updates are waiting (PackageUpdates.check), as a follow-up after an install and
 * from `updates:check-due`.
 *
 *   await CheckMachineUpdates.dispatch(machine.id).delay(now().addSeconds(20));
 */
import { Machine } from '@/server/models/Machine';
import { Job } from '@/server/queue/Job';
import { PackageUpdates } from '@/server/support/Machines/PackageUpdates';

export class CheckMachineUpdates extends Job {
    static override phpClass = 'App\\Jobs\\CheckMachineUpdates';

    override tries: number | null = 1;

    constructor(public machineId: number) {
        super();
    }

    override async handle(): Promise<void> {
        const machine = await Machine.query().find(this.machineId);
        if (machine !== null) {
            await PackageUpdates.check(machine);
        }
    }
}
