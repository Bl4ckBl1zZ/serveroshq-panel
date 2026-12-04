/**
 * App\Jobs\DeliverIntegrationEvent (ShouldQueue): sends one IntegrationEvent to its
 * account (a PagerDuty page, a Linear issue). One try; IntegrationEvents retries.
 */
import { IntegrationEvent } from '@/server/models/IntegrationEvent';
import { Job } from '@/server/queue/Job';
import { IntegrationEvents } from '@/server/support/Integrations/Incidents/IntegrationEvents';

export class DeliverIntegrationEvent extends Job {
    static override phpClass = 'App\\Jobs\\DeliverIntegrationEvent';

    override tries: number | null = 1;
    override timeout: number | null = 90;

    constructor(public eventId: number) {
        super();
    }

    override async handle(): Promise<void> {
        const event = await IntegrationEvent.query().find(this.eventId);
        if (event !== null) {
            await IntegrationEvents.make().deliver(event);
        }
    }
}
