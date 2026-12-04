/**
 * app/Console/Commands/DispatchAgents.php: `agents:dispatch`. Starts agents waiting for room
 * on their machine, or for a quiet hour.
 */
import { Command, type CommandContext } from '@/server/console/Command';
import { config } from '@/server/laravel/config';
import { AgentTasks } from '@/server/support/Agents/AgentTasks';

export const signature = 'agents:dispatch';

export const description = 'Start agents waiting for room on their machine, or for a quiet hour';

export async function handle(cmd: CommandContext): Promise<number> {
    if (!config('serveros.agents')) {
        return Command.SUCCESS;
    }
    const started = await AgentTasks.make().dispatch();
    if (started > 0) {
        cmd.info(`Started ${started} waiting agents.`);
    }

    return Command.SUCCESS;
}
