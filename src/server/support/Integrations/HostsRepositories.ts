/**
 * App\Support\Integrations\HostsRepositories: a provider that holds code a workspace
 * deploys, like GitLab. Its account page lists the projects apps are deployed from.
 */
import type { Integration } from '@/server/models/Integration';
import type { Provider } from './Provider';

export interface HostsRepositories {
    projects(integration: Integration): Promise<Record<string, unknown>[]>;
    usage(integration: Integration): Promise<string[]>;
    dependents(integration: Integration): Promise<string[]>;
}

export function hostsRepositories(provider: Provider | null): provider is Provider & HostsRepositories {
    return provider !== null && provider.implements('HostsRepositories');
}
