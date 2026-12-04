/**
 * App\Events\WorkspaceCreated: a workspace was created (extensions listen).
 *
 *   await Event.dispatch(new WorkspaceCreated(workspace, owner));
 */
import type { Model } from '@/server/orm/Model';

export class WorkspaceCreated {
    static phpClass = 'App\\Events\\WorkspaceCreated';

    constructor(
        /** App\Models\Workspace */
        readonly workspace: Model & Record<string, unknown>,
        /** App\Models\User */
        readonly owner: Model & Record<string, unknown>,
    ) {}
}
