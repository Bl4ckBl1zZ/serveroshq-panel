/**
 * App\Support\Integrations\Incidents\RoutesIncidents: a provider that opens something
 * when a problem starts and closes it when it ends.
 */
import type { Rules } from '@/server/laravel/validation';
import type { Integration } from '@/server/models/Integration';
import type { Provider } from '../Provider';
import type { DeliversEvents } from './DeliversEvents';
import type { Problem } from './Problem';

export interface RoutesIncidents extends DeliversEvents {
    /** Whether this account should hear about the problem now. */
    wants(integration: Integration, problem: Problem): boolean;
    settingsRules(integration: Integration): Rules;
    /** Turns the validated choices into the settings kept on the account. @throws IntegrationFailed */
    settings(integration: Integration, data: Record<string, unknown>): Promise<Record<string, unknown>>;
    /** The choices as the account page shows them. */
    settingsProps(integration: Integration): Promise<Record<string, unknown>>;
}

export function routesIncidents(provider: Provider | null): provider is Provider & RoutesIncidents {
    return provider !== null && provider.implements('RoutesIncidents');
}
