/**
 * App\Support\Integrations\PostsToChannels: a chat account that posts alerts and deploys
 * to channels (Slack, Teams): the account page picks what goes where and can send a test.
 */
import type { Rules } from '@/server/laravel/validation';
import type { Integration } from '@/server/models/Integration';
import type { Provider } from './Provider';

export interface PostsToChannels {
    settingsRules(): Rules;
    /** The choices to keep in the account's settings. @throws IntegrationFailed */
    settings(integration: Integration, data: Record<string, unknown>): Promise<Record<string, unknown>>;
    /** Posts a test message and says where it went. @throws IntegrationFailed */
    sendTest(integration: Integration): Promise<string>;
}

export function postsToChannels(provider: Provider | null): provider is Provider & PostsToChannels {
    return provider !== null && provider.implements('PostsToChannels');
}
