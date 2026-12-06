/**
 * App\Jobs\ImportRailwayTemplate (ShouldQueue, 1 try): imports the services a Railway
 * database template made, once they show up, by the names it gives them
 * (RailwayCreate.watchTemplate()). It looks a
 * minute after the deploy and again each minute while fewer than the template makes are
 * there, RailwayCreate.TEMPLATE_TRIES times in all. New in the port, not from the Laravel app.
 *
 * One job per deploy, not one per account, so a second database made within the minute
 * isn't dropped; importing skips what's imported already.
 */
import { now } from '@/server/laravel/clock';
import { ValidationException } from '@/server/laravel/validation';
import { Integration } from '@/server/models/Integration';
import { Job } from '@/server/queue/Job';
import { IntegrationFailed } from '@/server/support/Integrations/IntegrationFailed';
import { RailwayCreate } from '@/server/support/Integrations/Railway/RailwayCreate';

export class ImportRailwayTemplate extends Job {
    static override phpClass = 'App\\Jobs\\ImportRailwayTemplate';

    override tries: number | null = 1;

    /** A read of the environment and, when something showed up, of the account's inventory. */
    override timeout: number | null = 120;

    constructor(
        public integrationId: number,
        public userId: number | null,
        public projectId: string,
        public environmentId: string,
        /** The services in the environment before the template was deployed. */
        public before: string[],
        /** How many services the template makes. */
        public expected: number,
        /** The names it gives them: only new services with these names are imported. */
        public names: string[],
        public attempt = 1,
    ) {
        super();
    }

    override async handle(): Promise<void> {
        const integration = await Integration.query().with('workspace').find(this.integrationId);
        if (integration === null || integration.provider !== 'railway' || integration.status === Integration.FAILING) return;

        let waiting: boolean;
        try {
            waiting = (
                await RailwayCreate.make().watchTemplate(integration, {
                    integrationId: this.integrationId,
                    userId: this.userId,
                    projectId: this.projectId,
                    environmentId: this.environmentId,
                    before: this.before,
                    expected: this.expected,
                    names: this.names,
                })
            ).waiting;
        } catch (e) {
            // Railway busy, or the services not in its list yet: look again next time.
            if (!(e instanceof IntegrationFailed) && !(e instanceof ValidationException)) throw e;
            waiting = true;
        }

        if (waiting && this.attempt < RailwayCreate.TEMPLATE_TRIES) {
            await ImportRailwayTemplate.dispatch(this.integrationId, this.userId, this.projectId, this.environmentId, this.before, this.expected, this.names, this.attempt + 1).delay(
                now().addSeconds(RailwayCreate.TEMPLATE_AFTER),
            );
        }
    }
}
