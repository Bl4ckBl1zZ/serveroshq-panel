/**
 * App\Jobs\ApplyMachinePolicy (ShouldQueue, one try): send a machine the settings of the
 * policy it follows (MachinePolicies.sync), all of them or only those it reported wrong.
 *
 *   await ApplyMachinePolicy.dispatch(machine.id).afterCommit();
 */
import { Machine } from '@/server/models/Machine';
import { Job } from '@/server/queue/Job';
import { MachinePolicies } from '@/server/support/Machines/MachinePolicies';

export class ApplyMachinePolicy extends Job {
    static override phpClass = 'App\\Jobs\\ApplyMachinePolicy';

    override tries: number | null = 1;

    constructor(
        public machineId: number,
        public reported: Record<string, unknown> | null = null,
    ) {
        super();
    }

    override async handle(): Promise<void> {
        const machine = await Machine.query().find(this.machineId);
        if (machine !== null) {
            await MachinePolicies.sync(machine, this.reported);
        }
    }
}
