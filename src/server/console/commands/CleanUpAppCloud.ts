/**
 * app/Console/Commands/CleanUpAppCloud.php: `apps:cloud-cleanup`, every minute. Looks after what
 * apps pay for at cloud providers: load balancers whose removal failed are taken down again, and
 * cloud workers move on (joining, warm standby, idle teardown, and deleting the servers of those
 * that never came up or whose app went). It runs whether or not a daemon release that scales
 * apps is out, so nothing is left running and billed untracked.
 */
import { Command, type CommandContext } from '@/server/console/Command';
import { report } from '@/server/log';
import { ElasticNodes, type ElasticTotals } from '@/server/support/Deploys/ElasticNodes';

export const signature = 'apps:cloud-cleanup';

export const description = 'Take down app load balancers whose removal failed, and move cloud workers on, deleting the servers of ones that are done';

export async function handle(cmd: CommandContext): Promise<number> {
    let removed = 0;
    let workers: ElasticTotals = { provisioned: 0, ready: 0, terminated: 0 };
    try {
        const { AppLoadBalancing } = await import('@/server/support/Deploys/LoadBalancing/AppLoadBalancing');
        removed = await AppLoadBalancing.make().retryRemovals();
    } catch (e) {
        report(e);
    }
    try {
        workers = await ElasticNodes.make().reconcileAll();
    } catch (e) {
        report(e);
    }
    cmd.info(`Removed ${removed} load balancer(s); cloud workers: ${workers.provisioned} added, ${workers.ready} ready, ${workers.terminated} deleted.`);

    return Command.SUCCESS;
}
