/** app/Console/Commands/PanelBackupSchedule.php: `panel:backup-schedule`, read by the server's backup timer. */
import { Command, type CommandContext } from '@/server/console/Command';
import { PanelBackups } from '@/server/support/Updates/PanelBackups';

export const signature = 'panel:backup-schedule';

export const description = 'Tell the server when to back the install up and how many backups to keep, as chosen in the panel';

export async function handle(cmd: CommandContext): Promise<number> {
    cmd.line(await PanelBackups.forServer());

    return Command.SUCCESS;
}
