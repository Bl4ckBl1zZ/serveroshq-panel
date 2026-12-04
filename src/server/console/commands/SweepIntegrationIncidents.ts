/**
 * app/Console/Commands/SweepIntegrationIncidents.php: `integrations:incidents`, every
 * minute (routes/console.php, withoutOverlapping(5)). Opens what waits for a delay,
 * closes what's fixed and sends failed events again (IncidentRouter::sweep).
 */
import { Command } from '@/server/console/Command';
import { IncidentRouter } from '@/server/support/Integrations/Incidents/IncidentRouter';

export const signature = 'integrations:incidents';

export const description = 'Open, update and close PagerDuty alerts and Linear issues, and send what failed again';

export async function handle(): Promise<number> {
    await IncidentRouter.make().sweep();

    return Command.SUCCESS;
}
