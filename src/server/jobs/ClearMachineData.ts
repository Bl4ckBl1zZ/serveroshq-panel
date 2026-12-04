/**
 * App\Jobs\ClearMachineData (ShouldQueue, 3 tries, 30 minutes): a clear too big to run in the
 * request, by MachineDataEraser, with its state kept where the settings page reads it.
 *
 *   await ClearMachineData.dispatch(machine.id, ['logs'], user.id, false, ['nginx']);
 */
import { Machine } from '@/server/models/Machine';
import { User } from '@/server/models/User';
import { Job } from '@/server/queue/Job';
import { MachineDataEraser, type Counts } from '@/server/support/Machines/MachineDataEraser';

export class ClearMachineData extends Job {
    static override phpClass = 'App\\Jobs\\ClearMachineData';

    override tries: number | null = 3;
    override timeout: number | null = 1800;

    constructor(
        public machineId: number,
        public kinds: string[],
        public userId: number | null = null,
        public rescan = true,
        public services: string[] = [],
    ) {
        super();
    }

    override async handle(eraser: MachineDataEraser = MachineDataEraser.make()): Promise<void> {
        const machine = await Machine.query().find(this.machineId);
        if (machine === null) return;

        const only = this.services.length === 0 ? {} : { services: this.services };
        const previous = (await MachineDataEraser.status(machine))?.counts ?? [];
        await MachineDataEraser.setStatus(machine, { state: 'running', kinds: this.kinds, counts: previous, ...only });
        let counts: Counts;
        if (this.services.length > 0) {
            counts = { [MachineDataEraser.LOGS]: await eraser.clearServiceLogs(machine, this.services) };
        } else {
            const user = this.userId === null ? null : await User.query().find(this.userId);
            counts = await eraser.clear(machine, this.kinds, user, this.rescan);
        }
        await MachineDataEraser.setStatus(machine, { state: 'done', kinds: this.kinds, counts, ...only });
    }

    override async failed(): Promise<void> {
        await MachineDataEraser.setStatus(this.machineId, { state: 'failed', kinds: this.kinds, counts: [] });
    }
}
