/**
 * app/Console/Commands/RunAppSchedules.php: `apps:run-schedules`, every minute. Runs the
 * scheduled commands of apps that are due this minute, in their live containers.
 */
import { Command, type CommandContext } from '@/server/console/Command';
import { AppSchedules } from '@/server/support/Deploys/AppSchedules';

export const signature = 'apps:run-schedules';

export const description = 'Run the scheduled commands of apps that are due this minute, in their live containers';

export async function handle(cmd: CommandContext): Promise<number> {
    const ran = await AppSchedules.make().runDue();
    cmd.info(`Started ${ran.started} scheduled command(s), skipped ${ran.skipped}.`);

    return Command.SUCCESS;
}
