/**
 * App\Support\Integrations\Netbird\NetbirdProvider (app/Support/Integrations/Netbird/NetbirdProvider.php):
 * NetBird, on NetBird Cloud or a self-hosted management server. Its peers and which are
 * machines are kept by NetbirdDevices.
 */
import type { Integration } from '@/server/models/Integration';
import { Edition } from '@/server/support/Edition';
import { Capability } from '../Capability';
import { ConnectedAccount } from '../ConnectedAccount';
import { ConnectField } from '../ConnectField';
import { IntegrationFailed } from '../IntegrationFailed';
import { PinnedAddress } from '../PinnedAddress';
import { Provider, type ProviderContract } from '../Provider';
import { NetbirdClient } from './NetbirdClient';

export class NetbirdProvider extends Provider {
    override readonly contracts: readonly ProviderContract[] = [];

    key(): string {
        return 'netbird';
    }

    name(): string {
        return 'NetBird';
    }

    fields(): ConnectField[] {
        return [
            new ConnectField({
                key: 'token',
                label: Provider.t('Personal access token'),
                help: Provider.t('In NetBird, open User settings › Personal access tokens and make one. ServerOS uses it to read peers.'),
                link: 'https://app.netbird.io/',
                linkLabel: Provider.t('Open NetBird'),
                placeholder: Provider.t('Paste the token'),
                rules: ['required', 'string', 'min:20', 'max:2000', 'regex:/^\\S+$/'],
            }),
            new ConnectField({
                key: 'url',
                label: Provider.t('Management URL'),
                secret: false,
                help: Edition.selfHosted()
                    ? Provider.t('NetBird Cloud uses https://api.netbird.io. A self-hosted server uses the address you open it at. A private address needs MONITORS_ALLOW_PRIVATE=true on this ServerOS.')
                    : Provider.t('NetBird Cloud uses https://api.netbird.io. A self-hosted server uses the address you open it at.'),
                placeholder: NetbirdClient.URL,
                rules: ['nullable', 'string', 'max:200'],
                value: NetbirdClient.URL,
            }),
        ];
    }

    capabilities(): Capability[] {
        return [Capability.Netbird];
    }

    async verify(credentials: Record<string, string>): Promise<ConnectedAccount> {
        const typed = String(credentials.url ?? '').trim();
        const url = typed === '' ? NetbirdClient.URL : NetbirdClient.normalise(typed);
        if (url === null) {
            throw new IntegrationFailed(Provider.t('That isn’t a management URL. Use the https:// address you open NetBird at.'), IntegrationFailed.INVALID, null, 'url');
        }
        const peers = await new NetbirdClient(String(credentials.token ?? ''), url).peers();
        const cloud = url === NetbirdClient.URL;

        return new ConnectedAccount(cloud ? 'NetBird' : PinnedAddress.host(url), { url, peers: peers.length }, { url });
    }

    override async summary(integration: Integration): Promise<string> {
        const peers = Math.trunc(Number(integration.meta?.peers ?? 0)) || 0;

        return peers === 1 ? Provider.t('1 peer') : Provider.t(':count peers', { count: peers });
    }

    override async facts(integration: Integration): Promise<{ label: string; value: string }[]> {
        const url = String(integration.meta?.url ?? NetbirdClient.URL);

        return [
            { label: Provider.t('Management URL'), value: url === NetbirdClient.URL ? Provider.t('NetBird Cloud') : PinnedAddress.host(url) },
            { label: Provider.t('Peers'), value: String(Math.trunc(Number(integration.meta?.peers ?? 0)) || 0) },
        ];
    }

    override async dependents(_integration: Integration): Promise<string[]> {
        return [Provider.t('NetBird keeps the peers on the network. ServerOS just stops showing them.')];
    }

    client(integration: Integration): NetbirdClient {
        return new NetbirdClient(integration.credential('token'), integration.credential('url') || NetbirdClient.URL);
    }
}
