/** app/Console/Commands/RunMonitors.php: `monitors:run`, every minute (`--prune` at 03:17). */
import { Command, type CommandContext } from '@/server/console/Command';
import { now } from '@/server/laravel/clock';
import { MonitorCheck } from '@/server/models/MonitorCheck';
import { MonitorRunner } from '@/server/support/Monitors/MonitorRunner';

export const signature = 'monitors:run {--prune : Also delete checks older than a week}';

export const description = 'Check every uptime monitor that is due';

export async function handle(cmd: CommandContext): Promise<number> {
    const checked = await MonitorRunner.make().runDue();
    cmd.info(`Checked ${checked} ${checked === 1 ? 'monitor' : 'monitors'}.`);

    if (cmd.option('prune')) {
        const deleted = await MonitorCheck.query().where('checked_at', '<', now().subDays(MonitorCheck.KEEP_DAYS)).delete();
        cmd.info(`Deleted ${deleted} old checks.`);
    }

    return Command.SUCCESS;
}
