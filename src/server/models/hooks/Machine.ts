/** Machine hooks that call into domain code (loaded lazily: that code imports the models). */
import type { Machine } from '../Machine';

/**
 * Machine deleting (app/Models/Machine.php booted()): app copies on it, or of its apps on other
 * machines, go with it, along with its apps' load balancers and cloud workers.
 */
export async function machineDeleting(machine: Machine): Promise<void> {
    const { AppLoadBalancing } = await import('@/server/support/Deploys/LoadBalancing/AppLoadBalancing');
    await AppLoadBalancing.make().machineDeleting(machine);
    const { ElasticNodes } = await import('@/server/support/Deploys/ElasticNodes');
    await ElasticNodes.make().machineDeleting(machine);
    await machineLeaving(machine);
}

/** app(AppNodes::class)->machineLeaving($machine, null, deleting: true). */
export async function machineLeaving(machine: Machine): Promise<void> {
    const { AppNodes } = await import('@/server/support/Deploys/AppNodes');
    await new AppNodes().machineLeaving(machine, null, true);
}
