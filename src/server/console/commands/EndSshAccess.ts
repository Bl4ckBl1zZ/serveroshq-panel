/** app/Console/Commands/EndSshAccess.php: `ssh-access:end`, every minute (routes/console.php). */
import { Command, type CommandContext } from '@/server/console/Command';
import { SshAccess } from '@/server/support/Machines/SshAccess';

export const signature = 'ssh-access:end';

export const description = 'Take SSH keys off machines when their access has expired or their person has left the workspace';

export async function handle(cmd: CommandContext): Promise<number> {
    const done = await SshAccess.make().sweep();

    cmd.info(`Ended ${done.ended} SSH access, stopped waiting on ${done.stale}.`);

    return Command.SUCCESS;
}
