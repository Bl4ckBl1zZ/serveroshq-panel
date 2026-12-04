/** app/Console/Commands/FinishPanelUpdate.php: `panel:update-finished`, run by the server's updater. */
import { Command, type CommandContext } from '@/server/console/Command';
import { PanelUpdate } from '@/server/models/PanelUpdate';
import { PanelUpdates } from '@/server/support/Updates/PanelUpdates';

export const signature = 'panel:update-finished {update} {--failed= : Why the update failed}';

export const description = 'Record how an update from the panel went, then update the daemon on its workspace’s machines';

export async function handle(cmd: CommandContext): Promise<number> {
    const update = await PanelUpdate.query()
        .whereKey(Number.parseInt(String(cmd.argument('update') ?? ''), 10) || 0)
        .where('status', PanelUpdate.RUNNING)
        .first();
    if (update === null) {
        cmd.error('No update with that id is running.');
        return Command.FAILURE;
    }
    const failed = cmd.option('failed');
    if (typeof failed === 'string' && failed !== '') {
        await PanelUpdates.failed(update, failed);
        cmd.line(`${update.version}: failed`);
        return Command.SUCCESS;
    }
    const machines = await PanelUpdates.finish(update);
    await update.refresh();
    cmd.line(update.status === PanelUpdate.DONE ? `${update.version}: done, ${machines} machines sent the newest daemon` : `${update.version}: ${update.error}`);

    return Command.SUCCESS;
}
