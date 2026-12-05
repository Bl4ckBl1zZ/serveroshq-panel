/**
 * App\Support\Integrations\HasAccountPage: a provider with its own part of the account
 * page. The page loads it as the deferred `account` prop.
 */
import type { Integration } from '@/server/models/Integration';
import type { Provider } from './Provider';

/**
 * The request header the account page's Refresh sends (`x-serveros-refresh: account`), so the
 * provider reads the account again instead of what it keeps, without a parameter in the address.
 */
export const ACCOUNT_REFRESH_HEADER = 'x-serveros-refresh';

export interface AccountPageOptions {
    /** The person asked for a fresh read (ACCOUNT_REFRESH_HEADER). */
    refresh?: boolean;
}

export interface HasAccountPage {
    /** Never the account's credentials. */
    accountPage(integration: Integration, options?: AccountPageOptions): Promise<Record<string, unknown>>;
}

export function hasAccountPage(provider: Provider | null): provider is Provider & HasAccountPage {
    return provider !== null && provider.implements('HasAccountPage');
}
