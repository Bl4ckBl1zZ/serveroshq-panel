/**
 * App\Jobs\DeleteLogLines (ShouldQueue, 3 tries, 30 minutes): a big log delete, run on the
 * workspace's log store.
 */
import { Job } from '@/server/queue/Job';
import { LogDeletion, type Scope } from '@/server/support/Logs/LogDeletion';
import { LogStore } from '@/server/support/Logs/LogStore';

export class DeleteLogLines extends Job {
    static override phpClass = 'App\\Jobs\\DeleteLogLines';

    override tries: number | null = 3;

    override timeout: number | null = 1800;

    constructor(
        public workspaceId: number,
        public machineIds: number[],
        public scope: Scope,
        public upTo: number,
    ) {
        super();
    }

    override async handle(): Promise<void> {
        await LogDeletion.run(this.machineIds, this.scope, this.upTo, await LogStore.connection(this.workspaceId));
    }
}

/** Old workers must fail to load this job instead of applying the old SQLite predicate. */
export class DeleteLiteralLogLines extends DeleteLogLines {
    static override phpClass = 'App\\Jobs\\DeleteLiteralLogLines';
}
