/** app/Console/Commands/ClaimPanelUpdate.php: `panel:update-claim`, polled by the server's updater. */
import { Command, type CommandContext } from '@/server/console/Command';
import { PanelUpdates } from '@/server/support/Updates/PanelUpdates';

export const signature = 'panel:update-claim';

export const description = 'Hand the server the update someone asked for in the panel, if there is one';

export async function handle(cmd: CommandContext): Promise<number> {
    const update = await PanelUpdates.claim();
    if (update !== null) cmd.line(`${update.id} ${update.version}`);

    return Command.SUCCESS;
}
