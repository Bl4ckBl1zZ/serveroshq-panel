/**
 * app/Console/Commands/PushDaemonUpdate.php: `daemon:push-update`, offer the newest stable
 * daemon release to every connected machine that runs an older one, now.
 */
import { Command, type CommandContext } from '@/server/console/Command';
import { DaemonUpdates } from '@/server/support/DaemonUpdates';

export const signature = 'daemon:push-update {--arch= : Only machines on amd64 or arm64}';

export const description = 'Offer the newest stable daemon release to every connected machine that runs an older one, now';

export async function handle(cmd: CommandContext): Promise<number> {
    const arch = cmd.option('arch');
    const result = await DaemonUpdates.make().push(typeof arch === 'string' && arch !== '' ? arch : null);

    cmd.components.info(`${result.offered.length} machines offered the update${result.offered.length === 0 ? '.' : `: ${result.offered.join(', ')}`}`);
    for (const [machine, reason] of Object.entries(result.failed)) {
        cmd.components.warn(`${machine}: ${reason}`);
    }

    return Command.SUCCESS;
}
