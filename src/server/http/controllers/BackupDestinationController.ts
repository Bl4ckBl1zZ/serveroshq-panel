/** App\Http\Controllers\BackupDestinationController: where backups go, an S3 bucket or another machine. */
import { Gate } from '@/server/auth/gate';
import { Rule, ValidationException } from '@/server/laravel/validation';
import { Activity } from '@/server/models/Activity';
import { BackupDestination } from '@/server/models/BackupDestination';
import { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { Audited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { BackupDestinations } from '@/server/support/Backups/BackupDestinations';
import { BackupReceivers } from '@/server/support/Backups/BackupReceivers';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { Inertia } from '../inertia';
import type { Request } from '../Request';
import { back } from '../redirect';
import { abortUnless, ThrottleRequestsException } from '../responses';
import type { Handler } from '../types';

export const audit: ControllerAudit = {
    store: Audited,
    update: Audited,
    retry: Audited,
    destroy: Audited,
};

export const store: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    await Gate.authorize('manageMachines', workspace);
    await throttle(workspace, req);

    const type = String((await req.validate({ type: ['required', Rule.in([...BackupDestination.TYPES])] })).type);

    let destination: BackupDestination;
    if (type === 's3') {
        destination = await BackupDestinations.make().addS3(workspace, req.all());
    } else {
        const data = await req.validate({
            name: ['required', 'string', 'max:60'],
            machine_id: ['required', 'integer', Rule.exists('machines', 'id').where('workspace_id', workspace.id)],
        });
        const machine = await Machine.query().whereKey(data.machine_id).firstOrFail();
        destination = await BackupDestinations.make().addMachine(workspace, String(data.name), machine, req.user<User>()!);
    }

    await Activity.record(workspace, 'backup_destination.add', destination.name, null, null, { type });

    Inertia.flash('toast', {
        type: 'success',
        message: type === 's3' ? `Added ${destination.name}. A test upload went through.` : `Setting up ${destination.name} to receive backups.`,
    });

    return back();
};

export const update: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const destination = req.routeParameter<BackupDestination>('destination');
    abortUnless(destination.workspace_id === workspace.id, 404);
    await Gate.authorize('manageMachines', workspace);
    await throttle(workspace, req);

    const before = destination.name;
    if (destination.type === 's3') {
        const data = await BackupDestinations.make().s3(req.all(), destination.settings as Record<string, unknown> | null);
        await destination.fill({ name: data.name, settings: data.settings }).save();
    } else {
        await destination.fill(await req.validate({ name: ['required', 'string', 'max:60'] })).save();
    }

    if (destination.wasChanged()) {
        const meta: Record<string, unknown> = {};
        if (destination.wasChanged('name')) meta.from = before;
        if (destination.wasChanged('settings')) meta.settings = true;
        await Activity.record(workspace, 'backup_destination.update', destination.name, null, null, meta);
    } else {
        AuditContext.nothingChanged();
    }

    return back();
};

export const retry: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const destination = req.routeParameter<BackupDestination>('destination');
    abortUnless(destination.workspace_id === workspace.id && destination.type === 'machine', 404);
    await Gate.authorize('manageMachines', workspace);

    const machine = await destination.related<Machine | null>('machine');
    if (machine !== null) {
        const reason = await DaemonJobQueue.make().unavailable(machine);
        if (reason !== null) throw ValidationException.withMessages({ machine_id: reason });
    }
    await BackupReceivers.make().setUp(destination, req.user<User>()!);
    await Activity.record(workspace, 'backup_destination.retry', destination.name);

    return back();
};

export const destroy: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const destination = req.routeParameter<BackupDestination>('destination');
    abortUnless(destination.workspace_id === workspace.id, 404);
    await Gate.authorize('manageMachines', workspace);

    await BackupDestinations.make().remove(destination, req.user<User>()!);
    await Activity.record(workspace, 'backup_destination.remove', destination.name);

    Inertia.flash('toast', { type: 'success', message: `Removed ${destination.name}. Backups already there are untouched.` });

    return back();
};

/** The same limit as the API and MCP, counted together with them. */
async function throttle(workspace: Workspace, req: Request): Promise<void> {
    const wait = await BackupDestinations.throttle(workspace, req.user<User>()!);
    if (wait !== null) throw new ThrottleRequestsException('Too Many Attempts.', { 'Retry-After': String(wait) });
}
