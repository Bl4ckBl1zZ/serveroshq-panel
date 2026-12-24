/**
 * App\Support\Integrations\Tailscale\TailscaleProvider: a tailnet the workspace's machines
 * can join (TailnetChanges) and whose devices are matched to machines (TailscaleDevices).
 */
import { Integration } from '@/server/models/Integration';
import { TailscaleChange } from '@/server/models/TailscaleChange';
import { TailscaleDevice } from '@/server/models/TailscaleDevice';
import type { Machine } from '@/server/models/Machine';
import { rtrim } from '@/server/laravel/php';
import { Capability } from '../Capability';
import { ConnectedAccount } from '../ConnectedAccount';
import { ConnectField } from '../ConnectField';
import { IntegrationFailed } from '../IntegrationFailed';
import { Provider, type ProviderContract } from '../Provider';
import { TailscaleClient } from './TailscaleClient';

export class TailscaleProvider extends Provider {
    static readonly DEFAULT_TAGS = ['tag:serveros'];
    static readonly TAG_PATTERN = /^tag:[A-Za-z0-9][A-Za-z0-9-]{0,49}$/;

    override readonly contracts: readonly ProviderContract[] = [];

    key(): string {
        return 'tailscale';
    }

    name(): string {
        return 'Tailscale';
    }

    fields(): ConnectField[] {
        return [
            new ConnectField({
                key: 'token',
                label: Provider.t('API access token or OAuth client secret'),
                help: Provider.t('In Tailscale, open Settings › Keys and generate an API access token. Or make an OAuth client in Settings › OAuth clients with the devices:core and auth_keys scopes and the tags below, paste its secret here and its ID underneath.'),
                link: 'https://login.tailscale.com/admin/settings/keys',
                linkLabel: Provider.t('Open Tailscale keys'),
                placeholder: Provider.t('Paste the token'),
                rules: ['required', 'string', 'min:20', 'max:300', 'regex:/^\\S+$/'],
            }),
            new ConnectField({
                key: 'tailnet',
                label: Provider.t('Tailnet'),
                secret: false,
                help: Provider.t('Keep - for the token’s own tailnet, or use its name from Settings › General.'),
                placeholder: '-',
                rules: ['nullable', 'string', 'max:120', 'regex:/^[A-Za-z0-9._@+-]+$/'],
                value: TailscaleClient.DEFAULT_TAILNET,
            }),
            new ConnectField({
                key: 'client_id',
                label: Provider.t('OAuth client ID'),
                secret: false,
                help: Provider.t('Only for an OAuth client. Leave it empty for an access token.'),
                rules: ['nullable', 'string', 'max:120', 'regex:/^[A-Za-z0-9_-]+$/'],
            }),
        ];
    }

    capabilities(): Capability[] {
        return [Capability.Tailnet];
    }

    async verify(credentials: Record<string, string>): Promise<ConnectedAccount> {
        const token = String(credentials.token ?? '');
        const clientId = String(credentials.client_id ?? '').trim();
        if (clientId === '' && token.startsWith('tskey-client-')) {
            throw IntegrationFailed.hint(Provider.t('That’s an OAuth client secret. Add the client’s ID too.'), IntegrationFailed.INVALID, null, 'client_id');
        }
        const tailnet = TailscaleProvider.tailnetOf(credentials);
        const devices = await new TailscaleClient(token, tailnet, clientId === '' ? null : clientId).devices();
        const dns = TailscaleProvider.dnsName(devices);

        return new ConnectedAccount(tailnet !== TailscaleClient.DEFAULT_TAILNET ? tailnet : (dns ?? 'Tailscale'), {
            tailnet,
            dns,
            devices: devices.length,
            oauth: clientId !== '',
        });
    }

    override async summary(integration: Integration): Promise<string> {
        const devices = Math.trunc(Number(integration.meta?.devices ?? 0)) || 0;
        const machines = await TailscaleDevice.query().where('integration_id', integration.id).whereNotNull('machine_id').count();
        if (machines > 0) {
            return devices === 1 ? Provider.t('1 device, :machines on ServerOS', { machines }) : Provider.t(':count devices, :machines on ServerOS', { count: devices, machines });
        }

        return devices === 1 ? Provider.t('1 device') : Provider.t(':count devices', { count: devices });
    }

    override async facts(integration: Integration): Promise<{ label: string; value: string }[]> {
        const meta = integration.meta ?? {};
        const tailnet = String(meta.tailnet ?? TailscaleClient.DEFAULT_TAILNET);
        const facts = [{ label: Provider.t('Tailnet'), value: tailnet === TailscaleClient.DEFAULT_TAILNET ? Provider.t('The token’s own') : tailnet }];
        if (typeof meta.dns === 'string') facts.push({ label: Provider.t('MagicDNS'), value: meta.dns });
        facts.push({ label: Provider.t('Signs in with'), value: meta.oauth ? Provider.t('OAuth client') : Provider.t('Access token') });
        const tags = TailscaleProvider.tags(integration);
        facts.push({ label: Provider.t('Tags for new machines'), value: tags.length === 0 ? Provider.t('None') : tags.join(', ') });

        return facts;
    }

    override async usage(integration: Integration): Promise<string[]> {
        const rows = await TailscaleDevice.query().where('integration_id', integration.id).whereNotNull('machine_id').with('machine').get();
        const machines: string[] = [];
        for (const row of rows) {
            const name = (await row.related<Machine | null>('machine'))?.name;
            if (name) machines.push(name);
        }
        machines.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
        const joined = await TailscaleChange.query().where('integration_id', integration.id).where('kind', TailscaleChange.JOIN).where('state', 'done').count();
        const out: string[] = [];
        if (machines.length === 0) out.push(Provider.t('No machine is on this tailnet yet. Add one from its settings or from the list here.'));
        else if (machines.length === 1) out.push(Provider.t(':machine is on this tailnet. Its page shows its tailnet name and address.', { machine: machines[0] }));
        else if (machines.length <= 3) out.push(Provider.t(':machines are on this tailnet. Their pages show their tailnet names and addresses.', { machines: machines.join(', ') }));
        else out.push(Provider.t(':count machines are on this tailnet. Their pages show their tailnet names and addresses.', { count: machines.length }));
        if (joined > 0) {
            out.push(joined === 1 ? Provider.t('ServerOS put 1 machine on the tailnet with a one-off key.') : Provider.t('ServerOS put :count machines on the tailnet with one-off keys.', { count: joined }));
        }

        return out;
    }

    override async dependents(integration: Integration): Promise<string[]> {
        const machines = await TailscaleDevice.query().where('integration_id', integration.id).whereNotNull('machine_id').count();
        const active = await TailscaleChange.query().where('integration_id', integration.id).where('state', TailscaleChange.RUNNING).count();
        const out: string[] = [];
        if (machines > 0) {
            out.push(
                machines === 1
                    ? Provider.t('1 machine stays on the tailnet, but ServerOS stops showing its address and can’t take it off.')
                    : Provider.t(':count machines stay on the tailnet, but ServerOS stops showing their addresses and can’t take them off.', { count: machines }),
            );
        }
        if (active > 0) {
            out.push(active === 1 ? Provider.t('1 machine being added or taken off stops being followed.') : Provider.t(':count machines being added or taken off stop being followed.', { count: active }));
        }

        return out;
    }

    client(integration: Integration): TailscaleClient {
        const clientId = integration.credential('client_id').trim();
        return new TailscaleClient(integration.credential('token'), TailscaleProvider.tailnetOf(integration.credentials ?? {}), clientId === '' ? null : clientId);
    }

    static tags(integration: Integration): string[] {
        const tags = integration.setting('tags');
        if (tags === null || typeof tags !== 'object') return [...TailscaleProvider.DEFAULT_TAGS];

        return Object.values(tags as Record<string, unknown>).filter((tag): tag is string => typeof tag === 'string' && TailscaleProvider.TAG_PATTERN.test(tag));
    }

    static tailnetOf(credentials: Record<string, string>): string {
        const tailnet = String(credentials.tailnet ?? '').trim();
        return tailnet === '' ? TailscaleClient.DEFAULT_TAILNET : tailnet;
    }

    /** The tailnet's MagicDNS name, from its devices' names (web-1.tail1234.ts.net). */
    static dnsName(devices: Record<string, unknown>[]): string | null {
        for (const device of devices) {
            const name = rtrim(String(device.name ?? ''), '.');
            if ((device.isExternal ?? false) !== true && (name.match(/\./g) ?? []).length >= 2) {
                return name.slice(name.indexOf('.') + 1);
            }
        }

        return null;
    }
}
