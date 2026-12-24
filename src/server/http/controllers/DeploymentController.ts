/**
 * App\Http\Controllers\DeploymentController (app/Http/Controllers/DeploymentController.php):
 * every deploy and rollback across the workspace's machines, newest first. Each app's own page
 * keeps its full history; this is the recent ones in one place.
 *
 *   index  GET  {workspace}/deployments  workspace.deployments.index  (workspace/Deployments)
 */
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { Workspace } from '@/server/models/Workspace';
import { AppDeploys } from '@/server/support/Deploys/AppDeploys';
import { inertia } from '../inertia';
import type { Handler } from '../types';

export const LIMIT = 100;

export const index: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    // ServerOS's agent machines live on the Agents side, as on Services.
    const machines = new Map((await workspace.countedMachines().get()).map((machine: Machine) => [machine.id, machine]));
    const jobs = await DaemonJob.query()
        .whereIn('machine_id', [...machines.keys()])
        .whereIn('kind', [...DaemonJob.LONG_KINDS])
        .whereNotNull('service')
        .with({ user: (query) => query.select('id', 'name') })
        .latest()
        .limit(LIMIT)
        .get();

    return inertia('workspace/Deployments', {
        workspace: await workspace.toPageProps(),
        deploys: await Promise.all(
            jobs.map(async (job) => {
                const machine = machines.get(job.machine_id)!;
                // A failed deploy's explanation reads its machine's daemon.
                job.setRelation('machine', machine);

                return {
                    ...(await AppDeploys.row(job)),
                    machine: { id: machine.id, name: machine.name },
                    service: String(job.service),
                    name: machine.service_labels?.[`app:${job.service}`] ?? String(job.service),
                };
            }),
        ),
        limit: LIMIT,
    });
};
