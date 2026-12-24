/**
 * App\Http\Controllers\MachineDiskUsageController (app/Http/Controllers/MachineDiskUsageController.php).
 *
 *   store  POST {workspace}/machines/{machine}/disk-usage        workspace.machines.disk-usage.store  #[NotAudited]
 *   show   GET  {workspace}/machines/{machine}/disk-usage/{job}  workspace.machines.disk-usage.show
 */
import { Gate } from '@/server/auth/gate';
import type { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { NotAudited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { DiskUsage } from '@/server/support/Machines/DiskUsage';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { abortUnless, json } from '../responses';
import type { Handler } from '../types';

export const audit: ControllerAudit = { store: NotAudited('A read-only scan of the disk') };

export const store: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    abortUnless(machine.workspace_id === workspace.id, 404);
    await Gate.authorize('manageMachines', workspace);

    const reason = await DiskUsage.unavailable(machine);
    if (reason !== null) {
        return json({ error: reason }, 409);
    }

    let job: DaemonJob;
    try {
        job = await DaemonJobQueue.make().queue(machine, req.user<User>() as User, 'disk_usage', { type: 'disk_usage' }, null, DiskUsage.TIMEOUT);
    } catch (e) {
        if (!(e instanceof RuntimeException)) throw e;
        return json({ error: e.message }, 503);
    }

    return json(await DiskUsage.present(job), 202);
};

export const show: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    const job = req.routeParameter<DaemonJob>('job');
    abortUnless(machine.workspace_id === workspace.id && job.machine_id === machine.id && job.kind === 'disk_usage', 404);
    await Gate.authorize('manageMachines', workspace);

    return json(await DiskUsage.present(job));
};
