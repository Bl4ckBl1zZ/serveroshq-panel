/**
 * App\Http\Controllers\WorkspacePinController (app/Http/Controllers/WorkspacePinController.php):
 * pinning your workspaces to the sidebar.
 *
 *   store    POST    {workspace}/pins/{pinned}  workspace.pins.store    #[NotAudited]
 *   destroy  DELETE  {workspace}/pins/{pinned}  workspace.pins.destroy  #[NotAudited]
 */
import { now } from '@/server/laravel/clock';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { NotAudited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { back } from '../redirect';
import type { Request } from '../Request';
import { abortUnless } from '../responses';
import type { Handler } from '../types';

export const audit: ControllerAudit = {
    store: NotAudited('Personal: your pinned items'),
    destroy: NotAudited('Personal: your pinned items'),
};

export const store: Handler = async (req) => {
    await pin(req, req.routeParameter<Workspace>('pinned'), now());

    return back();
};

export const destroy: Handler = async (req) => {
    await pin(req, req.routeParameter<Workspace>('pinned'), null);

    return back();
};

async function pin(req: Request, pinned: Workspace, at: unknown): Promise<void> {
    const user = req.user<User>()!;
    abortUnless(await user.workspaces().whereKey(pinned.id).exists(), 404);

    await user.workspaces().updateExistingPivot(pinned.id, { pinned_at: at });
}
