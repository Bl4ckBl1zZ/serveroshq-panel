/**
 * App\Http\Controllers\MachineDataController (app/Http/Controllers/MachineDataController.php):
 * clearing what a machine has sent, one machine or several, while it stays connected.
 *
 *   clear         POST {workspace}/machines/{machine}/collected-data                    workspace.machines.collected-data.clear    #[Audited]
 *   clearSkipped  POST {workspace}/machines/{machine}/collected-data/skipped-services   workspace.machines.collected-data.skipped  #[Audited]
 *   bulk          POST {workspace}/machines/collected-data                              workspace.machines.collected-data.bulk     #[Audited]
 */
import { Gate } from '@/server/auth/gate';
import { Str } from '@/server/laravel/str';
import { Rule, ValidationException } from '@/server/laravel/validation';
import { Activity } from '@/server/models/Activity';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Audited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { LogSkipRules } from '@/server/support/Logs/LogSkipRules';
import { MachineDataEraser, type StartResult } from '@/server/support/Machines/MachineDataEraser';
import { Inertia } from '../inertia';
import type { Request } from '../Request';
import { back } from '../redirect';
import { abortUnless } from '../responses';
import type { Handler } from '../types';
import { isDatabaseError } from './LogController';

export const audit: ControllerAudit = { clear: Audited, clearSkipped: Audited, bulk: Audited };

const values = (v: unknown): unknown[] => (Array.isArray(v) ? v : v !== null && typeof v === 'object' ? Object.values(v) : []);

function words(kinds: string[]): string {
    if (kinds.length === MachineDataEraser.KINDS.length) return 'collected data';
    const names = kinds.map((kind) => (kind === MachineDataEraser.LOGS ? 'logs' : kind === MachineDataEraser.METRICS ? 'usage history' : 'discovered services'));

    return names.length === 1 ? names[0] : names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1];
}

async function run(workspace: Workspace, machine: Machine, kinds: string[], req: Request): Promise<StartResult> {
    let result: StartResult;
    try {
        result = await MachineDataEraser.make().start(machine, kinds, req.user<User>());
    } catch (e) {
        if (!isDatabaseError(e)) throw e;
        throw ValidationException.withMessages({ kinds: `Couldn’t reach where ${machine.name}’s logs are kept. Nothing was cleared from there; try again once it’s back.` });
    }
    await Activity.record(workspace, 'machine.data_clear', machine.name, machine, null, MachineDataEraser.activityMeta(result.counts, result.queued));

    return result;
}

export const clear: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    abortUnless(machine.workspace_id === workspace.id, 404);
    await Gate.authorize('manageMachines', workspace);
    const data = await req.validate({
        kinds: ['required', 'array', 'min:1'],
        'kinds.*': ['string', Rule.in([...MachineDataEraser.KINDS])],
        confirm: ['nullable', 'string', 'max:255'],
    });
    const kinds = MachineDataEraser.only(values(data.kinds));
    if (kinds.length === MachineDataEraser.KINDS.length && String(data.confirm ?? '').trim() !== machine.name) {
        throw ValidationException.withMessages({ confirm: `Type ${machine.name} to clear everything it has sent.` });
    }

    const result = await run(workspace, machine, kinds, req);

    Inertia.flash('toast', {
        type: 'success',
        message: result.queued
            ? `Clearing ${machine.name}’s ${words(kinds)}. It stays connected, and its settings show when it’s done.`
            : `Cleared ${machine.name}’s ${words(kinds)}. It’s still connected.`,
    });

    return back();
};

export const clearSkipped: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    abortUnless(machine.workspace_id === workspace.id, 404);
    await Gate.authorize('manageMachines', workspace);
    const data = await req.validate({
        services: ['required', 'array', 'min:1', 'max:200'],
        'services.*': ['required', 'string', 'max:200'],
    });
    const rules = (machine.log_skip ?? LogSkipRules.none()).services;
    const services = [...new Set(values(data.services).map(String).filter((service) => rules.some((rule) => LogSkipRules.matchesService(rule, service))))];
    if (services.length === 0) {
        throw ValidationException.withMessages({ services: 'None of those services are skipped on ' + machine.name + ' any more.' });
    }

    let result: StartResult;
    try {
        result = await MachineDataEraser.make().startServiceLogs(machine, services, req.user<User>());
    } catch (e) {
        if (!isDatabaseError(e)) throw e;
        throw ValidationException.withMessages({ services: `Couldn’t reach where ${machine.name}’s logs are kept. Nothing was deleted from there; try again once it’s back.` });
    }
    await Activity.record(workspace, 'machine.data_clear', machine.name, machine, null, {
        ...MachineDataEraser.activityMeta(result.counts, result.queued),
        skipped_services: services.length,
    });

    const count = result.counts[MachineDataEraser.LOGS] ?? 0;
    const lines = count.toLocaleString('en-US') + ' ' + Str.plural('line', count);
    Inertia.flash('toast', {
        type: 'success',
        message: result.queued ? `Deleting ${lines} from skipped services on ${machine.name}. Its settings show when it’s done.` : `Deleted ${lines} from skipped services on ${machine.name}.`,
    });

    return back();
};

export const bulk: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    await Gate.authorize('manageMachines', workspace);
    const data = await req.validate({
        machines: ['required', 'array', 'min:1', 'max:200'],
        'machines.*': ['integer', Rule.exists('machines', 'id').where('workspace_id', workspace.id)],
        kinds: ['required', 'array', 'min:1'],
        'kinds.*': ['string', Rule.in([...MachineDataEraser.KINDS])],
    });
    const kinds = MachineDataEraser.only(values(data.kinds));
    const machines = await workspace
        .machines()
        .whereKey(values(data.machines).map((id) => Math.trunc(Number(id))))
        .orderBy('name')
        .get();

    let queued = false;
    for (const machine of machines) {
        queued = (await run(workspace, machine, kinds, req)).queued || queued;
    }

    Inertia.flash('toast', {
        type: 'success',
        message: (queued ? 'Clearing ' : 'Cleared ') + words(kinds) + ' on ' + (machines.length === 1 ? machines[0].name : machines.length + ' machines') + '. They stay connected.',
    });

    return back();
};
