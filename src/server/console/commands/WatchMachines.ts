/** app/Console/Commands/WatchMachines.php: `machines:watch` (routes/console.php). */
import { Command, type CommandContext } from '@/server/console/Command';
import { MachineWatcher } from '@/server/support/Health/MachineWatcher';

export const signature = 'machines:watch';

export const description = 'Alert when a server stops reporting or its disk nearly fills';

export async function handle(cmd: CommandContext): Promise<number> {
    const sent = await MachineWatcher.make().run();
    cmd.info(`Sent ${sent} ` + (sent === 1 ? 'alert' : 'alerts') + '.');

    return Command.SUCCESS;
}
