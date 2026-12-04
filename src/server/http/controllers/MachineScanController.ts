/**
 * App\Http\Controllers\MachineScanController (app/Http/Controllers/MachineScanController.php).
 *
 *   discover  POST {workspace}/machines/{machine}/refresh  workspace.machines.refresh     #[NotAudited]
 *   store     POST {workspace}/machines/{machine}/scan     workspace.machines.scan.store  #[NotAudited]
 *   show      GET  {workspace}/machines/{machine}/scan     workspace.machines.scan.show
 */
import { Gate } from '@/server/auth/gate';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { NotAudited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { SecurityScan } from '@/server/support/SecurityScan';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { abortUnless, json } from '../responses';
import type { Handler } from '../types';

export const audit: ControllerAudit = {
    discover: NotAudited('Asks the machine to look again now; nothing changes'),
    store: NotAudited('A check for updates; installing them is recorded'),
};

export const discover: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    abortUnless(machine.workspace_id === workspace.id, 404);
    const queue = DaemonJobQueue.make();

    const scannedAt = (machine.inventory as Record<string, unknown> | null)?.scanned_at ?? null;

    const reason = await queue.unavailable(machine);
    if (reason !== null) {
        return json({ jobId: null, scannedAt, note: reason });
    }

    const job = await queue.rescan(machine, req.user<User>() as User);
    if (job === null) {
        return json({ jobId: null, scannedAt, note: 'Couldn’t reach the machine. Showing the last scan.' });
    }

    return json({ jobId: job.id, scannedAt }, 202);
};

export const store: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    abortUnless(machine.workspace_id === workspace.id, 404);
    await Gate.authorize('manageMachines', workspace);
    const queue = DaemonJobQueue.make();

    const reason = await queue.unavailable(machine);
    if (reason !== null) {
        return json({ jobId: null, note: reason });
    }

    let job: DaemonJob;
    try {
        job = await queue.queue(machine, req.user<User>() as User, 'package_updates', { type: 'package_updates', apply: false, security_only: false }, null, 180);
    } catch (e) {
        if (!(e instanceof RuntimeException)) throw e;
        return json({ jobId: null });
    }

    return json({ jobId: job.id }, 202);
};

export const show: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    abortUnless(machine.workspace_id === workspace.id, 404);

    let job: DaemonJob | null = null;
    const id = req.queryParam<unknown>('job');
    if (typeof id === 'string') {
        job = await DaemonJob.query().where('machine_id', machine.id).where('kind', 'package_updates').find(id);
    }

    const report = await new SecurityScan().report(machine, job);

    if (job === null && !req.filled('job')) {
        report.checks = report.checks.map((c) =>
            c.key === 'updates' && c.state === 'scanning' ? { ...c, state: 'unknown', summary: 'Not checked: commands are off on this panel' } : c,
        );
        report.finished = report.checks.every((c) => c.state !== 'scanning');
    }

    return json(report, 200, { 'Cache-Control': 'no-store, private' });
};
