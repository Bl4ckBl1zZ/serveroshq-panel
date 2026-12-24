/**
 * App\Support\Workspaces\DashboardRail: the side rail on the new dashboard, every machine in the
 * workspace as one small square, so which are up and which need a look shows on every page. Only for
 * people on the new dashboard, and only on a workspace's pages.
 */
import type { Request } from '@/server/http/Request';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';

export type RailState = 'waiting' | 'offline' | 'restart' | 'online';

export interface DashboardRailProps {
    machines: { id: number; name: string; state: RailState }[];
    more: number;
}

export const DashboardRail = {
    /** Squares beyond this are counted, not drawn. */
    LIMIT: 40,

    async for(req: Request, workspace: Workspace | null): Promise<DashboardRailProps | null> {
        const user = req.user<User>();
        if (workspace === null || !req.routeIs('workspace.*') || user === null || user.dashboard_design !== 'new') return null;

        // Agent machines live on the Agents side, as on Services.
        const machines = await workspace
            .countedMachines()
            .orderBy('name')
            .limit(DashboardRail.LIMIT)
            .select('id', 'name', 'uid', 'last_seen_at', 'disconnected_at', 'reboot_required', 'restarts')
            .get();
        const total = machines.length < DashboardRail.LIMIT ? machines.length : await workspace.countedMachines().count();

        return {
            machines: machines.map((machine) => ({ id: machine.id, name: machine.name, state: DashboardRail.state(machine) })),
            more: total - machines.length,
        };
    },

    /** waiting: not connected yet; offline; restart: up, but updates wait on a reboot; online. */
    state(machine: Machine): RailState {
        if (machine.uid == null) return 'waiting';
        if (!machine.isOnline()) return 'offline';
        return machine.needsReboot() ? 'restart' : 'online';
    },
};
