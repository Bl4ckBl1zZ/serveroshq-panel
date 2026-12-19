/**
 * App\Support\Integrations\Provider (app/Support/Integrations/Provider.php): a service a
 * workspace can connect an account of. See docs/integrations.md.
 *
 * PHP interfaces a provider implements (ManagesServers, ConnectsWithOAuth,
 * PostsToChannels...) are listed in its `contracts` array, by the interface's short
 * name, and checked with the guard each contract module exports
 * (`postsToChannels(provider)` is PHP's `$provider instanceof PostsToChannels`).
 * Methods that read the database or the network are async; the rest are sync like PHP.
 *
 *   class SlackProvider extends Provider {
 *       override readonly contracts = ['ConnectsWithOAuth', 'HasAccountPage', 'PostsToChannels'] as const;
 *       key() { return 'slack'; }
 *   }
 */
import { __, type Replace } from '@/server/laravel/translator';
import type { Integration } from '@/server/models/Integration';
import { Capability } from './Capability';
import type { ConnectedAccount } from './ConnectedAccount';
import type { ConnectField } from './ConnectField';

/** The PHP interfaces a provider can implement, by short name. */
export type ProviderContract =
    | 'ChoosesRegions'
    | 'ConnectsWithOAuth'
    | 'DeliversEvents'
    | 'HasAccountPage'
    | 'HostsRepositories'
    | 'KeepsCredentials'
    | 'LimitsServers'
    | 'ManagesLoadBalancers'
    | 'ManagesServers'
    | 'PostsToChannels'
    | 'PreparesServers'
    | 'RoutesIncidents'
    | 'RunsCommands'
    | 'SizesFreely'
    | 'StoresBackups';

export interface ProviderArray {
    key: string;
    name: string;
    fields: Record<string, unknown>[];
    capabilities: { key: string; label: string; description: string }[];
    multiple: boolean;
}

export abstract class Provider {
    /** PHP's `implements` list (see the module comment). RoutesIncidents implies DeliversEvents. */
    readonly contracts: readonly ProviderContract[] = [];

    /** The IntegrationCatalogue key this provider makes real, like "hetzner". */
    abstract key(): string;

    abstract name(): string;

    abstract fields(): ConnectField[];

    /**
     * Checks the credentials against the provider's real API.
     *
     * @throws IntegrationFailed
     */
    abstract verify(credentials: Record<string, string>): Promise<ConnectedAccount>;

    abstract capabilities(): Capability[];

    implements(contract: ProviderContract): boolean {
        return this.contracts.includes(contract) || (contract === 'DeliversEvents' && this.contracts.includes('RoutesIncidents'));
    }

    multipleAccounts(): boolean {
        return true;
    }

    /** The workspace permission that connects, manages and disconnects its accounts. */
    ability(): string {
        return 'manageMachines';
    }

    /** One line about the account for the Connected list, from its meta. */
    async summary(integration: Integration): Promise<string> {
        return integration.label;
    }

    attention(_integration: Integration): string | null {
        return null;
    }

    async facts(_integration: Integration): Promise<{ label: string; value: string }[]> {
        return [];
    }

    /** What the account is used for in this workspace, for its page. */
    async usage(_integration: Integration): Promise<string[]> {
        return [];
    }

    /** What stops working when it's disconnected. */
    async dependents(_integration: Integration): Promise<string[]> {
        return [];
    }

    /** Sets up what ServerOS keeps in step with the account, once it's connected and each time it's checked and works. */
    async connected(_integration: Integration): Promise<void> {}

    /** Takes back what ServerOS set up at the provider for this account, just before it's disconnected, and says so (null when there was nothing). */
    async disconnect(_integration: Integration): Promise<string | null> {
        return null;
    }

    /** What else disconnecting can take back, ticked in its dialog (each needs the typed confirm). */
    async disconnectChoices(_integration: Integration): Promise<{ key: string; label: string; detail: string }[]> {
        return [];
    }

    /** Like disconnect(), with the disconnectChoices() keys that were ticked. */
    async disconnectWith(integration: Integration, _chosen: string[]): Promise<string | null> {
        return this.disconnect(integration);
    }

    /** Another provider whose connected accounts' tokens this one can use instead of a pasted one (R2 uses Cloudflare's). */
    reusesTokenOf(): string | null {
        return null;
    }

    /** The credentials this provider takes from an account of reusesTokenOf(). */
    async reusedCredentials(_other: Integration): Promise<Record<string, string>> {
        return {};
    }

    /** Whether this panel can connect it at all. While it can't, its catalogue row stays as the panel has it, with unavailableNote(). */
    available(): boolean {
        return true;
    }

    unavailableNote(): string | null {
        return null;
    }

    /** A workspace path that starts the provider's own connect flow (an OAuth install) instead of the connect form. */
    connectPath(): string | null {
        return null;
    }

    can(capability: Capability): boolean {
        return this.capabilities().includes(capability);
    }

    /** What a capability does with this provider, when that differs from the usual words. */
    describe(capability: Capability): string {
        return capability.description();
    }

    managesServers(): boolean {
        return this.implements('ManagesServers');
    }

    toArray(): ProviderArray {
        return {
            key: this.key(),
            name: this.name(),
            fields: this.fields().map((field) => field.toArray()),
            capabilities: this.capabilities().map((capability) => ({ ...capability.toArray(), description: this.describe(capability) })),
            multiple: this.multipleAccounts(),
        };
    }

    /** Provider::t(): the translated line (or the text itself). */
    protected static t(text: string, replace: Replace = {}): string {
        return __(text, replace);
    }
}

export { Capability };
