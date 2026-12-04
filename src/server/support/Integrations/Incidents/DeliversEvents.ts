/**
 * App\Support\Integrations\Incidents\DeliversEvents: a provider ServerOS sends things to,
 * one IntegrationEvent at a time.
 */
import type { Integration } from '@/server/models/Integration';
import type { IntegrationEvent } from '@/server/models/IntegrationEvent';
import type { Provider } from '../Provider';

export interface DeliversEvents {
    /** Sends the event; returns what's worth keeping, with `skipped` set when there was nothing to do. @throws IntegrationFailed */
    deliver(integration: Integration, event: IntegrationEvent): Promise<Record<string, unknown>>;
    /** What the account page calls the event, like "Triggered". */
    eventLabel(event: IntegrationEvent): string;
}

export function deliversEvents(provider: Provider | null): provider is Provider & DeliversEvents {
    return provider !== null && provider.implements('DeliversEvents');
}
