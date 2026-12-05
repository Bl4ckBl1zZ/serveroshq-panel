/**
 * App\Jobs\RefreshRailwayService (ShouldQueue, 1 try): reads one imported Railway service
 * again a little after a change from the panel (RailwaySync.refresh()), so its status and
 * deployment catch up. Not unique: the account's SyncRailwayServices is one at a time, so a
 * change made while it waits or runs would otherwise never be read. New in the port, not from
 * the Laravel app.
 */
import { RailwayService } from '@/server/models/RailwayService';
import { Job } from '@/server/queue/Job';
import { RailwaySync } from '@/server/support/Integrations/Railway/RailwaySync';

export class RefreshRailwayService extends Job {
    static override phpClass = 'App\\Jobs\\RefreshRailwayService';

    override tries: number | null = 1;

    /** Two requests, each up to 15 seconds and tried three times. */
    override timeout: number | null = 120;

    constructor(public rowId: number) {
        super();
    }

    override async handle(): Promise<void> {
        const row = await RailwayService.query().find(this.rowId);
        if (row !== null) await RailwaySync.make().refresh(row);
    }
}
