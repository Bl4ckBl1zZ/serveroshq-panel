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
import { BackupReceivers } from '@/server/support/Backups/BackupReceivers';
import { S3Probe, type S3Settings } from '@/server/support/Backups/S3Probe';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { BackupStorage } from '@/server/support/Integrations/Storage/BackupStorage';
import { Inertia } from '../inertia';
import type { Request } from '../Request';
import { back } from '../redirect';
import { abortUnless } from '../responses';
import type { Handler } from '../types';

export const audit: ControllerAudit = {
    store: Audited,
    update: Audited,
    retry: Audited,
    destroy: Audited,
};

const filled = (v: unknown) => v !== null && v !== undefined && !(typeof v === 'string' && v.trim() === '');
const truthy = (v: unknown) => v === true || v === 1 || v === '1' || v === 'true' || v === 'on' || v === 'yes';

export const store: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    await Gate.authorize('manageMachines', workspace);

    const type = String((await req.validate({ type: ['required', Rule.in([...BackupDestination.TYPES])] })).type);
    const destination = new BackupDestination({ type });
    destination.workspace_id = workspace.id;

    if (type === 's3') {
        const data = await s3(req);
        await destination.fill({ name: data.name, settings: data.settings }).save();
    } else {
        const data = await req.validate({
            name: ['required', 'string', 'max:60'],
            machine_id: ['required', 'integer', Rule.exists('machines', 'id').where('workspace_id', workspace.id)],
        });
        const machine = await Machine.query().whereKey(data.machine_id).firstOrFail();
        const reason = await DaemonJobQueue.make().unavailable(machine);
        if (reason !== null) throw ValidationException.withMessages({ machine_id: reason });

        await destination.fill({ name: String(data.name).trim(), machine_id: machine.id }).save();
        await BackupReceivers.make().setUp(destination, req.user<User>()!);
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

    const before = destination.name;
    if (destination.type === 's3') {
        const data = await s3(req, destination.settings as Record<string, unknown> | null);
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

    await destination.machines().update({ backup_schedule: 'off' });
    const receiver = destination.type === 'machine' ? await destination.related<Machine | null>('machine') : null;
    await BackupStorage.make().destinationRemoved(destination);
    await destination.delete();
    // Its key stops working on the machine that took its backups.
    if (receiver !== null) {
        await BackupReceivers.make().sync(receiver, req.user<User>()!);
    }
    await Activity.record(workspace, 'backup_destination.remove', destination.name);

    Inertia.flash('toast', { type: 'success', message: `Removed ${destination.name}. Backups already there are untouched.` });

    return back();
};

async function s3(req: Request, current: Record<string, unknown> | null = null): Promise<{ name: string; settings: S3Settings }> {
    const data = await req.validate({
        name: ['required', 'string', 'max:60'],
        endpoint: ['required', 'string', 'max:253'],
        region: ['required', 'string', 'max:64', 'regex:/^[a-z0-9-]+$/i'],
        bucket: ['required', 'string', 'min:3', 'max:63', 'regex:/^[a-z0-9][a-z0-9.-]+[a-z0-9]$/'],
        access_key: ['required', 'string', 'max:200'],
        secret_key: [current === null ? 'required' : 'nullable', 'string', 'max:200'],
        path_style: ['boolean'],
        prefix: ['nullable', 'string', 'max:200', 'regex:/^[A-Za-z0-9._\\/-]*$/'],
    });

    const endpoint = String(data.endpoint)
        .trim()
        .replace(/\/+$/, '')
        .replace(/^https?:\/\//i, '')
        .toLowerCase();
    if (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}(?::\d+)?$/.test(endpoint)) {
        throw ValidationException.withMessages({ endpoint: "Use the storage endpoint's host, like s3.eu-west-2.amazonaws.com." });
    }

    const settings: S3Settings = {
        endpoint,
        region: String(data.region).toLowerCase(),
        bucket: String(data.bucket),
        access_key: String(data.access_key).trim(),
        secret_key: filled(data.secret_key) ? String(data.secret_key).trim() : String(current?.secret_key ?? ''),
        path_style: truthy(data.path_style ?? false),
        prefix: String(data.prefix ?? '').replace(/^\/+|\/+$/g, ''),
    };

    const problem = await S3Probe.make().check(settings);
    if (problem !== null) throw ValidationException.withMessages({ probe: problem });

    return { name: String(data.name).trim(), settings };
}
