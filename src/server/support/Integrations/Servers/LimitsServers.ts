/**
 * App\Support\Integrations\Servers\LimitsServers: a provider whose account holds servers
 * ServerOS can do less with than the account allows (OVHcloud's dedicated servers).
 */
import type { Capability } from '../Capability';
import type { Provider } from '../Provider';
import type { Server } from './Server';

export interface LimitsServers {
    /** What ServerOS can do with this one server. */
    capabilitiesOf(server: Server): Capability[];
}

export function limitsServers(provider: Provider | null): provider is Provider & LimitsServers {
    return provider !== null && provider.implements('LimitsServers');
}
