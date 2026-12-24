/**
 * App\Support\Imports\Installs (app/Support/Imports/Installs.php): where a platform ServerOS
 * imports from runs in a workspace, from what the daemon found on each machine: Dokploy's own
 * container (dokploy/dokploy, a Swarm service named dokploy), or Coolify's (coollabsio/coolify,
 * not its helper, realtime or sentinel images).
 */
import { ltrim, strval } from '@/server/laravel/php';
import type { Machine } from '@/server/models/Machine';
import type { Workspace } from '@/server/models/Workspace';
import { Platform } from './Platform';

type Bag = Record<string, unknown>;

export class Installs {
    /** The platform running on the machine, one of Platform.ALL, or null. */
    static on(machine: Machine): string | null {
        const services = (machine.inventory as Bag | null)?.services ?? [];
        const list = Array.isArray(services) ? services : services !== null && typeof services === 'object' ? Object.values(services) : [services];
        for (const service of list) {
            if (service === null || typeof service !== 'object') continue;
            const s = service as Bag;
            const details = (s.details ?? {}) as Bag;
            const image = repository(strval(details !== null && typeof details === 'object' ? (details.image ?? '') : ''));
            const name = ltrim(strval(s.name ?? ''), '/').toLowerCase();
            if (image === 'dokploy/dokploy' || /^dokploy(\.\d+(\.[a-z0-9]+)?)?$/.test(name)) return Platform.DOKPLOY;
            if (image === 'coollabsio/coolify') return Platform.COOLIFY;
        }

        return null;
    }

    /** The workspace's machines that run one, by id. */
    static async machines(workspace: Workspace): Promise<Map<number, string>> {
        const found = new Map<number, string>();
        for (const machine of (await workspace.machines().whereNotNull('inventory').get()) as Machine[]) {
            const platform = Installs.on(machine);
            if (platform !== null) found.set(machine.id, platform);
        }

        return found;
    }
}

/** An image's repository without its registry or tag: docker.io/coollabsio/coolify:4.7.6 is coollabsio/coolify. */
function repository(image: string): string {
    const parts = image.trim().toLowerCase().split('@')[0].split('/');
    if (parts.length > 1 && /[.:]|^localhost$/.test(parts[0])) parts.shift();
    parts.push((parts.pop() ?? '').split(':')[0]);

    return parts.join('/');
}
