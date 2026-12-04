/**
 * App\Http\Requests\DeleteWorkspaceRequest (app/Http/Requests/DeleteWorkspaceRequest.php):
 * deleting a workspace, confirmed by typing its address.
 *
 *   await DeleteWorkspaceRequest.resolve(req);
 */
import { Gate } from '@/server/auth/gate';
import { Rule } from '@/server/laravel/validation';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { formRequest } from '../FormRequest';
import type { Request } from '../Request';

const workspaceOf = (req: Request) => req.routeParameter<Workspace>('workspace');

export const DeleteWorkspaceRequest = formRequest({
    authorize: (req) => Gate.forUser(req.user<User>()).allows('delete', workspaceOf(req)),
    rules: (req) => ({
        confirmation: ['required', 'string', Rule.in([workspaceOf(req).slug])],
    }),
    messages: (req) => ({
        'confirmation.required': 'Type ' + workspaceOf(req).slug + ' to confirm.',
        'confirmation.in': 'That doesn’t match. Type ' + workspaceOf(req).slug + ' to confirm.',
    }),
});
