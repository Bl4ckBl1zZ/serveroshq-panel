/**
 * app/Console/Commands/PushIntegrationMetrics.php: `integrations:metrics`, every minute.
 * Queues a metrics push for each Grafana account that sends them and isn't stopped.
 */
import type { CommandContext } from '@/server/console/Command';
import { PushGrafanaMetrics } from '@/server/jobs/PushGrafanaMetrics';
import { Integration } from '@/server/models/Integration';

export const signature = 'integrations:metrics';

export const description = 'Send each workspace’s machine, service and monitor metrics to the Grafana Cloud (OTLP) endpoints it set up';

export async function handle(cmd: CommandContext): Promise<number> {
    let sent = 0;
    for (const integration of await Integration.query().where('provider', 'grafana').whereNotNull('settings').get()) {
        const push = integration.setting('push');
        if (push === null || typeof push !== 'object' || Array.isArray(push) || (push as Record<string, unknown>).failing) continue;
        await PushGrafanaMetrics.dispatch(integration.id);
        sent++;
    }
    cmd.info(`Queued ${sent} metric pushes.`);

    return 0;
}
