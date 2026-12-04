/**
 * App\Support\Integrations\Servers\SizesFreely: a provider whose servers have no fixed
 * types: cores, memory and disk are picked by hand (Proxmox VE).
 */
import type { Integration } from '@/server/models/Integration';
import type { Provider } from '../Provider';
import type { Server } from './Server';
import type { ServerSize } from './ServerSize';
import type { SizeChange } from './SizeChange';
import type { SizeLimits } from './SizeLimits';

export interface SizesFreely {
    sizeLimits(integration: Integration, server: Server): Promise<SizeLimits>;
    /** Applies a new size; a change that needs a restart restarts the server only when restart is true. */
    resizeTo(integration: Integration, id: string, size: ServerSize, restart: boolean): Promise<SizeChange>;
}

export function sizesFreely(provider: Provider | null): provider is Provider & SizesFreely {
    return provider !== null && provider.implements('SizesFreely');
}
