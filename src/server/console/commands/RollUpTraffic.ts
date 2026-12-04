/**
 * app/Console/Commands/RollUpTraffic.php: `traffic:roll-up`, every ten minutes
 * (routes/console.php). Counts the sites' new traffic minutes into their hours.
 */
import { Command, type CommandContext } from '@/server/console/Command';
import { TrafficRollup } from '@/server/models/TrafficRollup';

export const signature = 'traffic:roll-up';

export const description = "Count the sites' traffic minutes that came in since the last run into their hours, so the 7 and 30 day views stay current";

export async function handle(cmd: CommandContext): Promise<number> {
    const hours = await TrafficRollup.rollUp();
    cmd.info(`Wrote ${hours} traffic hours.`);
    return Command.SUCCESS;
}
