/** app/Console/Commands/MovesTick.php: `moves:tick`, every minute (routes/console.php). */
import { Command, type CommandContext } from '@/server/console/Command';
import { now } from '@/server/laravel/clock';
import { MachineMoves } from '@/server/support/Machines/MachineMoves';

export const signature = 'moves:tick';

export const description = 'Move machine moves on: jobs whose finish was missed, data waiting for the destination, keys to take back';

export async function handle(_cmd: CommandContext): Promise<number> {
    await MachineMoves.make().tick(now());

    return Command.SUCCESS;
}
