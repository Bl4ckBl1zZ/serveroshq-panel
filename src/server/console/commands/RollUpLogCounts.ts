import { Command, type CommandContext } from '@/server/console/Command';
import { LogCounts } from '@/server/support/Logs/LogCounts';

export const signature = 'logs:roll-up-counts';
export const description = 'Sum each finished hour of log line counts, so the Logs chart over days reads hours instead of every minute';

export async function handle(cmd: CommandContext): Promise<number> {
    const hours = await LogCounts.rollUpHours();
    cmd.info(hours === 1 ? 'Summed 1 hour.' : `Summed ${hours} hours.`);
    return Command.SUCCESS;
}
