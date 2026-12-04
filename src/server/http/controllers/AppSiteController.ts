/**
 * App\Http\Controllers\AppSiteController (app/Http/Controllers/AppSiteController.php): an
 * app's site switches (maintenance page, password, redirects), changed at once on the
 * machine without a redeploy.
 *
 *   update  PUT {workspace}/machines/{machine}/apps/{service}/site   #[Audited]
 */
import { Gate } from '@/server/auth/gate';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Audited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { isRuntimeException } from '@/server/support/Deploys/php';
import { SiteSwitches } from '@/server/support/Deploys/SiteSwitches';
import { abortIf, abortUnless, json } from '../responses';
import type { Handler } from '../types';
import { AppVersionController } from './AppVersionController';

export const audit: ControllerAudit = { update: Audited };

type Bag = Record<string, unknown>;

export const update: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    const service = String(req.routeParameter('service'));
    await Gate.authorize('manageMachines', workspace);
    abortUnless(machine.workspace_id === workspace.id, 404);
    abortIf((await AppVersionController.lastDeployOf(machine, service)) === null, 404, 'This service wasn’t deployed from code.');

    let record;
    try {
        record = await SiteSwitches.make().update(machine, service, req.user<User>() as User, req.only(SiteSwitches.fields()));
    } catch (e) {
        if (isRuntimeException(e)) return json({ error: e.message }, 409);
        throw e;
    }

    const command = (await AppVersionController.lastDeployOf(machine, service))?.command as Bag | null | undefined;
    const job = command?.job as Bag | undefined;
    const domains = job?.domains;
    const list = Array.isArray(domains) ? domains : domains !== null && typeof domains === 'object' ? Object.values(domains) : domains === undefined || domains === null ? [] : [domains];

    return json({ jobId: record.id, site: await SiteSwitches.props((await machine.fresh()) ?? machine, service, list) }, 202);
};
