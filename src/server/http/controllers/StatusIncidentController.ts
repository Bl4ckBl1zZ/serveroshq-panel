/** App\Http\Controllers\StatusIncidentController: posting, updating and deleting status page incidents. */
import { Gate } from '@/server/auth/gate';
import { Activity } from '@/server/models/Activity';
import { Machine } from '@/server/models/Machine';
import type { StatusIncident } from '@/server/models/StatusIncident';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Audited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { StatusIncidents } from '@/server/support/StatusPages/StatusIncidents';
import { back } from '../redirect';
import { abortUnless } from '../responses';
import type { Handler } from '../types';

export const audit: ControllerAudit = { store: Audited, update: Audited, destroy: Audited };

export const store: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    await Gate.authorize('manageMachines', workspace);
    const data = await req.validate(StatusIncidents.openRules(workspace) as never);

    const machine = data.machine_id !== undefined && data.machine_id !== null ? ((await Machine.query().whereKey(data.machine_id).first()) as Machine | null) : null;
    const incident = await StatusIncidents.open(workspace, machine, req.user<User>() ?? null, String(data.title), String(data.impact), String(data.state), String(data.message));
    await Activity.record(workspace, StatusIncidents.action(incident.state, true), incident.title, machine);

    return back();
};

export const update: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const incident = req.routeParameter<StatusIncident>('incident');
    abortUnless(incident.workspace_id === workspace.id, 404);
    await Gate.authorize('manageMachines', workspace);
    const data = await req.validate(StatusIncidents.updateRules() as never);

    await StatusIncidents.update(incident, req.user<User>() ?? null, String(data.state), String(data.message), (data.impact as string | null | undefined) ?? null);
    await Activity.record(workspace, StatusIncidents.action(String(data.state)), incident.title, await incident.related<Machine | null>('machine'));

    return back();
};

export const destroy: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const incident = req.routeParameter<StatusIncident>('incident');
    abortUnless(incident.workspace_id === workspace.id, 404);
    await Gate.authorize('manageMachines', workspace);

    const machine = await incident.related<Machine | null>('machine');
    await incident.delete();
    await Activity.record(workspace, 'status_page.incident_delete', incident.title, machine);

    return back();
};
