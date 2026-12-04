/** app/Console/Commands/TickRollouts.php: `updates:tick`, every minute (routes/console.php). */
import { Command, type CommandContext } from '@/server/console/Command';
import { PackageRollouts } from '@/server/support/Machines/PackageRollouts';

export const signature = 'updates:tick';

export const description = 'Start OS update rollouts on time and move them along, batch by batch';

export async function handle(cmd: CommandContext): Promise<number> {
    const count = await PackageRollouts.make().tick();
    if (count > 0) {
        cmd.info(`${count} rollout(s) looked at.`);
    }

    return Command.SUCCESS;
}
