/**
 * App\Support\Integrations\Servers\ChoosesRegions: a provider whose servers are listed one
 * region at a time (AWS). The account's settings keep the chosen "regions"; the default
 * region is always one.
 */
import type { Integration } from '@/server/models/Integration';
import type { Provider } from '../Provider';
import type { ServerLocation } from './ServerLocation';

export interface ChoosesRegions {
    /** Every region the account can use. */
    regions(integration: Integration): Promise<ServerLocation[]>;
    /** The regions servers are listed in and made in, the default first. */
    chosenRegions(integration: Integration): string[];
    defaultRegion(integration: Integration): string;
}

export function choosesRegions(provider: Provider | null): provider is Provider & ChoosesRegions {
    return provider !== null && provider.implements('ChoosesRegions');
}
