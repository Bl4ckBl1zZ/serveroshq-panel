/**
 * App\Jobs\SyncRailwayServices (ShouldQueue, ShouldBeUnique per account for ten minutes, 1
 * try): one sync of the services an account imported from Railway (RailwaySync). New in the
 * port, not from the Laravel app.
 */
import { Integration } from '@/server/models/Integration';
import { Job } from '@/server/queue/Job';
import { RailwaySync } from '@/server/support/Integrations/Railway/RailwaySync';

export class SyncRailwayServices extends Job {
    static override phpClass = 'App\\Jobs\\SyncRailwayServices';

    static override shouldBeUnique = true;

    override tries: number | null = 1;

    /** A sync is a few rounds of four requests, each up to 15 seconds and tried three times. */
    override timeout: number | null = 300;

    override uniqueFor = 600;

    constructor(public integrationId: number) {
        super();
    }

    override uniqueId(): string {
        return String(this.integrationId);
    }

    override async handle(): Promise<void> {
        const integration = await Integration.query().with('workspace').find(this.integrationId);
        if (integration !== null && integration.provider === 'railway') await RailwaySync.make().sync(integration);
    }
}
