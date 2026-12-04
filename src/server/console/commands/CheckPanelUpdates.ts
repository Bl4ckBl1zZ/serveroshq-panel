/** app/Console/Commands/CheckPanelUpdates.php: `panel:check-updates`, hourly on self-hosted installs. */
import { Command, type CommandContext } from '@/server/console/Command';
import { config } from '@/server/laravel/config';
import { PanelUpdates } from '@/server/support/Updates/PanelUpdates';

export const signature = 'panel:check-updates';

export const description = 'Check for a newer ServerOS release';

export async function handle(cmd: CommandContext): Promise<number> {
    const check = await PanelUpdates.check();
    if (!check.reached) {
        cmd.warn('Couldn’t reach ' + String(config('serveros.updates.feed_url') ?? '') + '.');
        return Command.FAILURE;
    }
    const available = await PanelUpdates.available();
    cmd.line(available === null ? `ServerOS ${PanelUpdates.current()} is the newest.` : `ServerOS ${available.version} is out.`);

    return Command.SUCCESS;
}
