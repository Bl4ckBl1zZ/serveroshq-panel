/**
 * App\Http\Controllers\AppScalingController (app/Http/Controllers/AppScalingController.php):
 * an app's Scaling tab: how many copies it runs, by hand or on its own, and the log of every
 * scaling decision.
 *
 *   show    GET {workspace}/machines/{machine}/apps/{service}/scaling   #[NotAudited]
 *   update  PUT {workspace}/machines/{machine}/apps/{service}/scaling   #[Audited]
 */
import { Gate } from '@/server/auth/gate';
import { Activity } from '@/server/models/Activity';
import { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Audited, NotAudited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { AppScaling } from '@/server/support/Deploys/AppScaling';
import { abortIf, abortUnless, json } from '../responses';
import type { Handler } from '../types';
import { AppVersionController } from './AppVersionController';

export const audit: ControllerAudit = { show: NotAudited('Shows an app’s scaling and its log; nothing changes'), update: Audited };

const sorted = (ids: number[]): string => JSON.stringify([...ids].sort((a, b) => a - b));

export const show: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    const service = String(req.routeParameter('service'));
    await Gate.authorize('view', workspace);
    abortUnless(machine.workspace_id === workspace.id, 404);
    abortIf((await AppVersionController.lastDeployOf(machine, service)) === null, 404, 'This service wasn’t deployed from code.');

    return json(await AppScaling.props(machine, service));
};

export const update: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    const service = String(req.routeParameter('service'));
    await Gate.authorize('manageMachines', workspace);
    abortUnless(machine.workspace_id === workspace.id, 404);
    abortIf((await AppVersionController.lastDeployOf(machine, service)) === null, 404, 'This service wasn’t deployed from code.');

    const before = await AppScaling.setting(machine, service);
    const changed = await AppScaling.make().change(machine, service, req.only(['mode', 'replicas', 'min', 'max', 'cpu_target', 'nodes']), req.user<User>() as User);
    const after = changed.setting;
    const same = before.mode === after.mode && sorted(before.nodes) === sorted(after.nodes) && (after.mode === 'manual'
        ? before.replicas === after.replicas
        : after.mode === 'auto'
            ? before.min === after.min && before.max === after.max && before.cpuTarget === after.cpuTarget
            : true);
    if (same && changed.job === null) {
        AuditContext.nothingChanged();
    } else {
        // The other machines it may run on, by name.
        const nodes = after.nodes.length === 0 ? {} : { nodes: await Machine.query().whereKey(after.nodes).orderBy('name').pluck<string>('name') };
        await Activity.record(workspace, 'app.scaling', service, machine, null, after.mode === 'manual'
            ? { mode: 'manual', replicas: after.replicas, ...nodes }
            : after.mode === 'auto'
                ? { mode: 'auto', min: after.min, max: after.max, cpu_target: after.cpuTarget, ...nodes }
                : { mode: 'off' });
    }

    return json({ ...(await AppScaling.props((await machine.fresh()) ?? machine, service)), jobId: changed.job?.id ?? null });
};
