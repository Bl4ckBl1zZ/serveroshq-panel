/**
 * app/Console/Commands/AutoscaleApps.php: `apps:autoscale`, every minute. Scales apps with
 * auto-scaling on up or down to the copies their CPU needs, within their limits.
 */
import { Command, type CommandContext } from '@/server/console/Command';
import { Autoscaler } from '@/server/support/Deploys/Autoscaler';

export const signature = 'apps:autoscale';

export const description = 'Scale apps with auto-scaling on up or down to the copies their CPU needs, within their limits';

export async function handle(cmd: CommandContext): Promise<number> {
    const done = await Autoscaler.make().run();
    cmd.info(`Scaled ${done.up} app(s) up and ${done.down} down; ${done.held} held steady.`);

    return Command.SUCCESS;
}
