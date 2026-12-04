/**
 * App\Http\Controllers\WorkspaceController (app/Http/Controllers/WorkspaceController.php).
 *
 *   store    POST  workspaces                  workspaces.store            #[Audited] (another workspace, maybe with machines moved in)
 *   movable  GET   workspaces/movable-machines  workspaces.movable-machines (JSON for the new-workspace dialog)
 */
import { MoveMachines } from '@/server/actions/Machines/MoveMachines';
import { CreateWorkspace } from '@/server/actions/Workspaces/CreateWorkspace';
import { transaction } from '@/server/db';
import { Plan } from '@/server/enums/Plan';
import { ValidationException } from '@/server/laravel/validation';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import { Workspace } from '@/server/models/Workspace';
import { Audited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { Edition } from '@/server/support/Edition';
import { MovableMachines } from '@/server/support/Machines/MovableMachines';
import { Inertia } from '../inertia';
import { machinesToMove, StoreWorkspaceRequest } from '../requests/StoreWorkspaceRequest';
import { json } from '../responses';
import type { Handler } from '../types';

export const audit: ControllerAudit = { store: Audited };

export const store: Handler = async (req) => {
    const data = await StoreWorkspaceRequest.resolve(req);
    const user = req.user<User>()!;
    const picked = (data.machines as unknown[] | null | undefined) ?? [];
    const machines = await machinesToMove(req, data);

    if (picked.length !== machines.length) {
        throw ValidationException.withMessages({ machines: 'Some of those machines can’t be moved by you. Refresh and pick again.' });
    }
    const limit = moveLimit(user);
    if (limit !== null && machines.length > limit) {
        throw ValidationException.withMessages({
            machines: `A new workspace can take up to ${limit} machines during its trial. Pick fewer, or move more once it has a plan.`,
        });
    }

    const [workspace, notes] = await transaction(async (): Promise<[Workspace, string[]]> => {
        const created = await new CreateWorkspace().create(user, (data.workspace as string | null | undefined) ?? null, (data.name as string | null | undefined) ?? null);

        return [created, machines.length === 0 ? [] : await MoveMachines.make().move(machines, created, user)];
    });

    const moved = machines.length;
    const message = `Created ${workspace.name}` + (moved > 0 ? ' and moved in ' + (moved === 1 ? '1 machine' : `${moved} machines`) : '');

    Inertia.flash('toast', {
        type: notes.length === 0 ? 'success' : 'warning',
        message: notes.length === 0 ? message : message + '. ' + notes.join(' '),
    });

    return Inertia.location(workspace.url());
};

export const movable: Handler = async (req) => {
    const user = req.user<User>()!;
    const groups = new Map<number, Machine[]>();
    for (const machine of await MovableMachines.for(user, req)) {
        const list = groups.get(machine.workspace_id) ?? [];
        list.push(machine);
        groups.set(machine.workspace_id, list);
    }

    const workspaces = [];
    for (const machines of groups.values()) {
        workspaces.push({
            name: (await machines[0].related<Workspace>('workspace'))!.name,
            machines: machines.map((machine) => ({
                id: machine.id,
                name: machine.name,
                online: machine.isOnline(),
                services: Math.trunc(Number(machine.services_count)) || 0,
            })),
        });
    }

    return json({
        trial: CreateWorkspace.getsTrial(user),
        limit: moveLimit(user),
        workspaces,
        ...(Edition.selfHosted() ? { selfHosted: true } : {}),
    });
};

function moveLimit(user: User): number | null {
    return CreateWorkspace.getsTrial(user) ? Plan.machineLimit(Workspace.TRIAL_PLAN) : null;
}
