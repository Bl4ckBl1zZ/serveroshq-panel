/**
 * App\Http\Controllers\MachineTunnelController (app/Http/Controllers/MachineTunnelController.php):
 * serving a machine's apps through a Cloudflare Tunnel (self-hosted only). The token goes
 * to the daemon, which runs cloudflared with it and switches the proxy to plain HTTP.
 *
 *   store    POST   {workspace}/machines/{machine}/tunnel        workspace.machines.tunnel.store    #[Audited]
 *   destroy  DELETE {workspace}/machines/{machine}/tunnel        workspace.machines.tunnel.destroy  #[Audited]
 *   show     GET    {workspace}/machines/{machine}/tunnel/{job}  workspace.machines.tunnel.show
 */
import { Gate } from '@/server/auth/gate';
import { config } from '@/server/laravel/config';
import { __ } from '@/server/laravel/translator';
import { ValidationException } from '@/server/laravel/validation/ValidationException';
import { Activity } from '@/server/models/Activity';
import type { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Audited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { CloudflareTunnel } from '@/server/support/Machines/CloudflareTunnel';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import type { Request } from '../Request';
import { abortUnless, json } from '../responses';
import type { Handler } from '../types';

export const audit: ControllerAudit = { store: Audited, destroy: Audited };

export const store: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    await authorizeFor(workspace, machine);
    const data = await req.validate({ token: ['required', 'string', 'max:4096'] });

    const raw = String(data.token);
    let token = raw.replace(/\s+/g, '');
    // Pasted the whole install command: the token is its last word.
    if (raw.includes('cloudflared')) {
        const words = raw.trim().split(/\s+/);
        token = words[words.length - 1] ?? '';
    }
    if (CloudflareTunnel.tunnelId(token) === null) {
        throw ValidationException.withMessages({ token: __('That isn’t a Cloudflare Tunnel token. Copy it from the tunnel’s install command in Cloudflare (Networking › Tunnels).') });
    }

    return send(workspace, machine, req, { type: 'tunnel', action: 'up', token });
};

export const destroy: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    await authorizeFor(workspace, machine);

    return send(workspace, machine, req, { type: 'tunnel', action: 'down' });
};

export const show: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    const job = req.routeParameter<DaemonJob>('job');
    abortUnless(machine.workspace_id === workspace.id && job.machine_id === machine.id && job.kind === CloudflareTunnel.KIND, 404);

    return json({
        state: job.isStale() ? 'stale' : job.state,
        phase: job.phase ?? null,
        error: job.error ?? null,
        tunnel: (await machine.fresh())?.tunnel ?? null,
    });
};

async function authorizeFor(workspace: Workspace, machine: Machine): Promise<void> {
    abortUnless(machine.workspace_id === workspace.id && CloudflareTunnel.offered(), 404);
    await Gate.authorize('manageMachines', workspace);
}

async function send(workspace: Workspace, machine: Machine, req: Request, job: { type: string; action: string; token?: string }) {
    if (!CloudflareTunnel.supported(machine)) {
        return json({ error: __('Update the ServerOS daemon on :name to :version or later first.', { name: machine.name, version: config<string>('daemon.tunnel_since') }) }, 409);
    }
    if ((await CloudflareTunnel.changing(machine)) !== null) {
        return json({ error: __('The tunnel is already being changed on this machine. Try again in a moment.') }, 409);
    }
    const queue = DaemonJobQueue.make();
    const reason = await queue.unavailable(machine);
    if (reason !== null) {
        return json({ error: reason }, 409);
    }

    let record: DaemonJob;
    try {
        // Installing cloudflared can take a few minutes on a slow mirror.
        record = await queue.queue(machine, req.user<User>() as User, CloudflareTunnel.KIND, job, null, 600);
    } catch (e) {
        if (!(e instanceof RuntimeException)) throw e;
        return json({ error: e.message }, 503);
    }
    await Activity.record(workspace, 'machine.tunnel', machine.name, machine, null, { action: job.action });

    return json({ jobId: record.id }, 202);
}
