/**
 * App\Support\Integrations\ConnectsWithOAuth: a provider connected by signing in there
 * (OAuth) instead of pasting a token. Its connectPath() is integrations/oauth/{provider},
 * which sends the person to authorizeUrl(); the provider sends them back to
 * integrations/oauth/{provider}/callback with a code.
 */
import type { Request } from '@/server/http/Request';
import type { ConnectedAccount } from './ConnectedAccount';
import type { Provider } from './Provider';

export interface ConnectsWithOAuth {
    authorizeUrl(state: string): string;
    /** Swaps the provider's answer for the account, its token in `credentials`. @throws IntegrationFailed */
    exchange(request: Request): Promise<ConnectedAccount>;
    /** What tells one account there from another (Slack's team id). */
    accountId(account: ConnectedAccount): string;
}

export function connectsWithOAuth(provider: Provider | null): provider is Provider & ConnectsWithOAuth {
    return provider !== null && provider.implements('ConnectsWithOAuth');
}
