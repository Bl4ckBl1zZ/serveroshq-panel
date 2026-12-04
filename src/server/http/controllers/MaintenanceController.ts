/**
 * App\Http\Controllers\MaintenanceController (app/Http/Controllers/MaintenanceController.php):
 * a machine's maintenance window now or planned, and muting a monitor.
 *
 *   start     POST   {workspace}/machines/{machine}/maintenance                     workspace.machines.maintenance.start     #[Audited]
 *   end       DELETE {workspace}/machines/{machine}/maintenance                     workspace.machines.maintenance.end       #[Audited]
 *   suggest   GET    {workspace}/machines/{machine}/maintenance/quiet-time          workspace.machines.maintenance.suggest
 *   schedule  POST   {workspace}/machines/{machine}/maintenance/scheduled           workspace.machines.maintenance.schedule  #[Audited]
 *   cancel    DELETE {workspace}/machines/{machine}/maintenance/scheduled/{window}  workspace.machines.maintenance.cancel    #[Audited]
 *   mute      POST   {workspace}/monitors/{monitor}/mute                            workspace.monitors.mute                  #[Audited]
 *   unmute    DELETE {workspace}/monitors/{monitor}/mute                            workspace.monitors.unmute                #[Audited]
 *
 * DURATIONS stays on the MaintenanceController class export (the chat commands read it).
 */
import { Gate } from '@/server/auth/gate';
import { Carbon } from '@/server/laravel/carbon';
import { now } from '@/server/laravel/clock';
import { Rule } from '@/server/laravel/validation';
import { Activity } from '@/server/models/Activity';
import type { Machine } from '@/server/models/Machine';
import { MaintenanceWindow } from '@/server/models/MaintenanceWindow';
import type { Monitor } from '@/server/models/Monitor';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Audited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { ScheduledMaintenance } from '@/server/support/Maintenance/ScheduledMaintenance';
import { Inertia } from '../inertia';
import { back } from '../redirect';
import { abortUnless, json } from '../responses';
import type { Handler } from '../types';

export class MaintenanceController {
    static readonly phpClass = 'App\\Http\\Controllers\\MaintenanceController';

    /** The maintenance and mute lengths people can pick, in minutes. */
    static readonly DURATIONS = [30, 60, 120, 240, 480, 1440];
}

export const audit: ControllerAudit = { start: Audited, schedule: Audited, cancel: Audited, end: Audited, mute: Audited, unmute: Audited };

const isFilled = (v: unknown): boolean => v !== null && v !== undefined && !(typeof v === 'string' && v.trim() === '') && !(Array.isArray(v) && v.length === 0);

/** PHP's truthiness of a validated `boolean` field ('0', 'false', 0, false are false). */
function bool(v: unknown): boolean {
    return v === true || v === 1 || v === '1' || v === 'true' || v === 'on' || v === 'yes';
}

export const start: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    abortUnless(machine.workspace_id === workspace.id, 404);
    await Gate.authorize('manageMachines', workspace);

    const data = await req.validate({
        minutes: ['required', 'integer', Rule.in(MaintenanceController.DURATIONS)],
        reason: ['nullable', 'string', 'max:200'],
        public: ['required', 'boolean'],
    });

    const minutes = Number.parseInt(String(data.minutes), 10);
    await machine
        .forceFill({
            maintenance_until: now().addMinutes(minutes),
            maintenance_reason: isFilled(data.reason) ? String(data.reason).trim() : null,
            maintenance_public: bool(data.public),
        })
        .save();
    await Activity.record(workspace, 'machine.maintenance', machine.name, machine, null, {
        minutes,
        reason: machine.maintenance_reason,
    });

    return back();
};

export const schedule: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    abortUnless(machine.workspace_id === workspace.id, 404);
    await Gate.authorize('manageMachines', workspace);

    const data = await req.validate(
        {
            starts_at: ['required', 'date', 'after:now', 'before:' + now().addDays(MaintenanceWindow.MAX_DAYS_AHEAD).toIso8601String()],
            minutes: ['required', 'integer', Rule.in(MaintenanceController.DURATIONS)],
            reason: ['nullable', 'string', 'max:200'],
            public: ['required', 'boolean'],
            action: ['required', Rule.in([...MaintenanceWindow.ACTIONS])],
        },
        {
            'starts_at.after': 'Pick a time in the future.',
            'starts_at.before': `Maintenance can be planned up to ${MaintenanceWindow.MAX_DAYS_AHEAD} days ahead.`,
        },
    );

    const window = await ScheduledMaintenance.make().schedule(
        machine,
        req.user<User>() as User,
        Carbon.parse(String(data.starts_at)),
        Number.parseInt(String(data.minutes), 10),
        data.reason === undefined || data.reason === null ? null : String(data.reason),
        bool(data.public),
        String(data.action),
    );

    Inertia.flash('toast', {
        type: 'success',
        message: `Maintenance planned for ${window.starts_at.format('j M, H:i')} UTC.` + (window.public ? ' It’s on the status page now.' : ''),
    });

    return back();
};

export const cancel: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    const window = req.routeParameter<MaintenanceWindow>('window');
    abortUnless(machine.workspace_id === workspace.id && window.machine_id === machine.id, 404);
    await Gate.authorize('manageMachines', workspace);

    await ScheduledMaintenance.make().cancel(window, req.user<User>() as User);

    return back();
};

export const suggest: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    abortUnless(machine.workspace_id === workspace.id, 404);
    await Gate.authorize('manageMachines', workspace);

    return json({ quiet: await ScheduledMaintenance.make().quietTime(machine) });
};

export const end: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    abortUnless(machine.workspace_id === workspace.id, 404);
    await Gate.authorize('manageMachines', workspace);

    if (machine.inMaintenance()) {
        await machine.forceFill({ maintenance_until: null, maintenance_reason: null }).save();
        await Activity.record(workspace, 'machine.maintenance_end', machine.name, machine);
    } else {
        AuditContext.nothingChanged();
    }
    await MaintenanceWindow.query()
        .where('machine_id', machine.id)
        .where('state', 'active')
        .update({ state: 'done', phase: null, finished_at: now(), outcome: 'Ended early from the panel.' });

    return back();
};

export const mute: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const monitor = req.routeParameter<Monitor>('monitor');
    abortUnless(monitor.workspace_id === workspace.id, 404);
    await Gate.authorize('manageMachines', workspace);

    const minutes = Number.parseInt(String((await req.validate({ minutes: ['required', 'integer', Rule.in(MaintenanceController.DURATIONS)] })).minutes), 10);
    await monitor.forceFill({ muted_until: now().addMinutes(minutes) }).save();
    await Activity.record(workspace, 'monitor.mute', monitor.name, await monitor.related<Machine | null>('machine'), null, { minutes });

    return back();
};

export const unmute: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const monitor = req.routeParameter<Monitor>('monitor');
    abortUnless(monitor.workspace_id === workspace.id, 404);
    await Gate.authorize('manageMachines', workspace);

    await monitor.forceFill({ muted_until: null }).save();
    await Activity.record(workspace, 'monitor.unmute', monitor.name, await monitor.related<Machine | null>('machine'));

    return back();
};
