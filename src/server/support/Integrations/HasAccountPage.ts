/**
 * App\Support\Integrations\HasAccountPage: a provider with its own part of the account
 * page. The page loads it as the deferred `account` prop.
 */
import type { Integration } from '@/server/models/Integration';
import type { Provider } from './Provider';

export interface HasAccountPage {
    /** Never the account's credentials. */
    accountPage(integration: Integration): Promise<Record<string, unknown>>;
}

export function hasAccountPage(provider: Provider | null): provider is Provider & HasAccountPage {
    return provider !== null && provider.implements('HasAccountPage');
}
