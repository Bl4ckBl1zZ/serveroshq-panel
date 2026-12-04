/** App\Http\Middleware\RecordWorkspaceVisit: a successful workspace page GET counts as that person's visit today. */
import { Workspace } from '@/server/models/Workspace';
import { Visits } from '@/server/support/Stats/Visits';
import { Impersonation } from '../../impersonation';
import type { Middleware } from '../../types';

export const recordWorkspaceVisit: Middleware = async (req, next) => {
    const res = await next(req);

    const workspace = req.routeParameter<unknown>('workspace', null);
    const user = req.user<{ getKey(): unknown }>();
    if (req.isMethod('GET') && workspace instanceof Workspace && user !== null && res.status >= 200 && res.status < 300 && !Impersonation.active(req)) {
        await Visits.record(workspace.id, Number(user.getKey()));
    }

    return res;
};
