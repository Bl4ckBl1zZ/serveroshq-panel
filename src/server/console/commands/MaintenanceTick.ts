/** app/Console/Commands/MaintenanceTick.php: `maintenance:tick`, every minute (routes/console.php). */
import { Command, type CommandContext } from '@/server/console/Command';
import { ScheduledMaintenance } from '@/server/support/Maintenance/ScheduledMaintenance';

export const signature = 'maintenance:tick';

export const description = 'Start planned maintenance on time, move its work along, and finish it';

export async function handle(cmd: CommandContext): Promise<number> {
    const changed = await ScheduledMaintenance.make().tick();
    if (changed > 0) {
        cmd.info(`${changed} maintenance window(s) moved on.`);
    }

    return Command.SUCCESS;
}
