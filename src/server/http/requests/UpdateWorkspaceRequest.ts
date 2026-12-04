/** App\Http\Requests\UpdateWorkspaceRequest: renaming a workspace (settings). */
import { Gate } from '@/server/auth/gate';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { formRequest } from '../FormRequest';

export const UpdateWorkspaceRequest = formRequest({
    authorize: (req) => Gate.forUser(req.user<User>()).allows('manageSettings', req.routeParameter<Workspace>('workspace')),
    rules: () => ({
        name: ['required', 'string', 'max:255'],
    }),
});
