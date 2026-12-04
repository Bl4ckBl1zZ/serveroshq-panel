/**
 * app/Console/Commands/ReleaseWaitingDeploys.php: `deploys:release-waiting`, every minute. Sends
 * push deploys that waited for an earlier deploy, once it has finished or gone quiet.
 */
import { Command, type CommandContext } from '@/server/console/Command';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import { DeployOnPush } from '@/server/support/Deploys/DeployOnPush';

export const signature = 'deploys:release-waiting';

export const description = 'Send push deploys that waited for an earlier deploy, once it has finished or gone quiet';

export async function handle(cmd: CommandContext): Promise<number> {
    let sent = 0;
    const seen = new Set<string>();

    for (const job of await DaemonJob.query().where('held', true).where('state', 'queued').with('machine').get()) {
        const key = `${job.machine_id}|${job.service}`;
        if (seen.has(key)) continue;
        seen.add(key);
        if (typeof job.service === 'string' && (await DeployOnPush.release(job.getRelation<Machine>('machine'), job.service)) !== null) sent++;
    }

    cmd.info(`Sent ${sent} waiting deploy(s).`);

    return Command.SUCCESS;
}
