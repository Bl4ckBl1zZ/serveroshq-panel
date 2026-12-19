import { Job } from '@/server/queue/Job';
import { Heartbeat } from '@/server/support/Heartbeat';

export class RecordQueueHeartbeat extends Job {
    static override phpClass = 'App\\Jobs\\RecordQueueHeartbeat';
    static override shouldBeUnique = true;
    override uniqueFor = 1800;

    override async handle(): Promise<void> {
        await Heartbeat.Worker.record();
    }
}
