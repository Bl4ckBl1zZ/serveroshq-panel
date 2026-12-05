/**
 * `integrations:railway`, every five minutes: queues a sync for each Railway account with
 * imported services that isn't failing (SyncRailwayServices, RailwaySync). New in the port,
 * not from the Laravel app.
 */
import type { CommandContext } from '@/server/console/Command';
import { SyncRailwayServices } from '@/server/jobs/SyncRailwayServices';
import { Integration } from '@/server/models/Integration';

export const signature = 'integrations:railway';

export const description = 'Sync imported Railway services: status, usage and cost';

export async function handle(cmd: CommandContext): Promise<number> {
    const accounts = await Integration.query().where('provider', 'railway').where('status', '!=', Integration.FAILING).whereHas('railwayServices').orderBy('id').get();
    for (const integration of accounts) await SyncRailwayServices.dispatch(integration.id);
    cmd.info(`Queued ${accounts.length} Railway syncs.`);

    return 0;
}
