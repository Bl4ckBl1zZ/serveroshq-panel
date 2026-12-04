/**
 * App\Support\Integrations\KeepsCredentials: a provider whose credentials already live
 * where the rest of the panel reads them, like AI keys in workspace_ai_keys. Its
 * integration row keeps none.
 */
import type { Integration } from '@/server/models/Integration';
import type { User } from '@/server/models/User';
import type { Provider } from './Provider';

export interface KeepsCredentials {
    keep(integration: Integration, credentials: Record<string, string>, by: User): Promise<void>;
    credentials(integration: Integration): Promise<Record<string, string>>;
}

export function keepsCredentials(provider: Provider | null): provider is Provider & KeepsCredentials {
    return provider !== null && provider.implements('KeepsCredentials');
}
