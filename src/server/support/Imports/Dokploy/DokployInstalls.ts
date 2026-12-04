/**
 * App\Support\Imports\Dokploy\DokployInstalls (app/Support/Imports/Dokploy/DokployInstalls.php):
 * where Dokploy runs in a workspace, from what the daemon found on each machine:
 * Dokploy's own container (dokploy/dokploy), which runs as a Swarm service named dokploy.
 */
import { ltrim, strval } from '@/server/laravel/php';
import type { Machine } from '@/server/models/Machine';
import type { Workspace } from '@/server/models/Workspace';

type Bag = Record<string, unknown>;

export class DokployInstalls {
    static on(machine: Machine): boolean {
        const services = (machine.inventory as Bag | null)?.services ?? [];
        const list = Array.isArray(services) ? services : services !== null && typeof services === 'object' ? Object.values(services) : [services];
        for (const service of list) {
            if (service === null || typeof service !== 'object') continue;
            const s = service as Bag;
            const details = (s.details ?? {}) as Bag;
            const image = strval(details !== null && typeof details === 'object' ? (details.image ?? '') : '').toLowerCase();
            const name = ltrim(strval(s.name ?? ''), '/').toLowerCase();
            if (image.startsWith('dokploy/dokploy:') || image === 'dokploy/dokploy' || /^dokploy(\.\d+(\.[a-z0-9]+)?)?$/.test(name)) return true;
        }

        return false;
    }

    /** The workspace's machines that run Dokploy. */
    static async machines(workspace: Workspace): Promise<number[]> {
        const machines = await workspace.machines().whereNotNull('inventory').get();

        return machines.filter((machine) => DokployInstalls.on(machine)).map((machine) => machine.id);
    }
}
