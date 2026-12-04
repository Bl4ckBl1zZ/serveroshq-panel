/**
 * App\Support\Integrations\Servers\PreparesServers: a provider that makes a server in two
 * goes: create() starts it (Proxmox clones a template), and prepare() gives it its size
 * and settings and starts it once that's done.
 */
import type { Integration } from '@/server/models/Integration';
import type { Provider } from '../Provider';
import type { NewServer } from './NewServer';

export interface PreparesServers {
    /** The action to wait on while it starts, or null when there's none to follow. */
    prepare(integration: Integration, id: string, server: NewServer): Promise<string | null>;
}

export function preparesServers(provider: Provider | null): provider is Provider & PreparesServers {
    return provider !== null && provider.implements('PreparesServers');
}
