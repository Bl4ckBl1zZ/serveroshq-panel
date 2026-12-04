/**
 * App\Http\Controllers\MachineFirewallController (app/Http/Controllers/MachineFirewallController.php).
 *
 *   store  POST {workspace}/machines/{machine}/firewall        workspace.machines.firewall.store  #[Audited]
 *   show   GET  {workspace}/machines/{machine}/firewall/{job}  workspace.machines.firewall.show
 */
import { Gate } from '@/server/auth/gate';
import { Rule } from '@/server/laravel/validation';
import { Activity } from '@/server/models/Activity';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Audited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { Firewall } from '@/server/support/Firewall';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { abortUnless, json } from '../responses';
import type { Handler } from '../types';

export const audit: ControllerAudit = { store: Audited };

export const store: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    abortUnless(machine.workspace_id === workspace.id, 404);
    await Gate.authorize('manageMachines', workspace);
    const data = await req.validate({
        action: ['required', Rule.in(['open', 'close'])],
        port: ['required', 'integer', 'between:1,65535'],
        proto: ['sometimes', Rule.in(['tcp', 'udp'])],
    });
    const port = Number.parseInt(String(data.port), 10);
    const proto = String(data.proto ?? 'tcp');
    const action = String(data.action);

    const refused = action === 'close' ? Firewall.refuseClose(machine, port, proto) : Firewall.report(machine) === null ? Firewall.unavailable(null) : null;
    if (refused !== null) {
        return json({ error: refused }, 409);
    }
    if (await changing(machine)) {
        return json({ error: 'The firewall is already being changed on this machine. Try again in a moment.' }, 409);
    }
    const queue = DaemonJobQueue.make();
    const reason = await queue.unavailable(machine);
    if (reason !== null) {
        return json({ error: reason }, 409);
    }

    let record: DaemonJob;
    try {
        record = await queue.queue(machine, req.user<User>() as User, 'firewall_rule', firewallJob(action, port, proto), null, 120);
    } catch (e) {
        if (!(e instanceof RuntimeException)) throw e;
        return json({ error: e.message }, 503);
    }
    await Activity.record(workspace, 'machine.firewall', machine.name, machine, null, { action, port: `${port}/${proto}` });

    return json({ jobId: record.id }, 202);
};

export const show: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    const job = req.routeParameter<DaemonJob>('job');
    abortUnless(machine.workspace_id === workspace.id && job.machine_id === machine.id && job.kind === 'firewall_rule', 404);

    const result = (job.result ?? {}) as Record<string, unknown>;

    return json({
        state: job.isStale() ? 'stale' : job.state,
        phase: job.phase ?? null,
        error: job.error ?? null,
        exposure: result.exposure ?? null,
    });
};

/** MachineFirewallController::job(). */
export function firewallJob(action: string, port: number, proto: string): { type: string; action: string; rule: string } {
    return { type: 'firewall_rule', action, rule: `${port}/${proto}` };
}

/** MachineFirewallController::changing(). */
export async function changing(machine: Machine): Promise<boolean> {
    const jobs = await DaemonJob.query().where('machine_id', machine.id).where('kind', 'firewall_rule').whereIn('state', ['queued', 'running']).get();

    return jobs.some((job) => !job.isStale());
}

export const MachineFirewallController = { job: firewallJob, changing };
