/**
 * App\Http\Requests\StoreWorkspaceRequest (app/Http/Requests/StoreWorkspaceRequest.php):
 * making another workspace, maybe moving machines into it.
 *
 *   const data = await StoreWorkspaceRequest.resolve(req);
 *   await machinesToMove(req, data)
 */
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import { MovableMachines } from '@/server/support/Machines/MovableMachines';
import { workspaceSlugs } from '@/server/support/WorkspaceSlugs';
import { formRequest } from '../FormRequest';
import type { Request } from '../Request';

export async function machinesToMove(req: Request, validated: Record<string, unknown>): Promise<Machine[]> {
    const ids = ((validated.machines as unknown[] | null | undefined) ?? []).map((id) => Math.trunc(Number(id)) || 0);
    if (ids.length === 0) return [];

    return (await MovableMachines.for(req.user<User>()!, req)).filter((machine) => ids.includes(machine.id));
}

export const StoreWorkspaceRequest = formRequest({
    authorize: () => true,
    prepare: (req) => {
        const workspace = req.input('workspace');
        if (typeof workspace === 'string') {
            req.merge({ workspace: workspace.trim().toLowerCase().trim().replace(/^-+|-+$/g, '') });
        }
    },
    rules: () => ({
        name: ['required', 'string', 'max:255'],
        workspace: ['nullable', ...workspaceSlugs().rules()],
        machines: ['nullable', 'array', 'max:100'],
        'machines.*': ['integer', 'distinct'],
    }),
});
