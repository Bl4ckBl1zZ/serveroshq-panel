/**
 * App\Support\Integrations\Cloudflare\CloudflareProvider: DNS records and cache purges
 * in a Cloudflare account's zones (CloudflareDns does the work).
 */
import { Cache } from '@/server/laravel/cache';
import { now } from '@/server/laravel/clock';
import { Integration } from '@/server/models/Integration';
import { IntegrationDnsRecord } from '@/server/models/IntegrationDnsRecord';
import { Capability } from '../Capability';
import { ConnectedAccount } from '../ConnectedAccount';
import { ConnectField } from '../ConnectField';
import { IntegrationFailed } from '../IntegrationFailed';
import { asList, asRecord } from '../php';
import { Provider, type ProviderContract } from '../Provider';
import { CloudflareClient } from './CloudflareClient';

export interface Zone {
    id: string;
    name: string;
    status: string;
    account: string | null;
    account_id: string | null;
}

const ZONES_MINUTES = 10;

export class CloudflareProvider extends Provider {
    override readonly contracts: readonly ProviderContract[] = [];

    key(): string {
        return 'cloudflare';
    }

    name(): string {
        return 'Cloudflare';
    }

    fields(): ConnectField[] {
        return [
            new ConnectField({
                key: 'token',
                label: Provider.t('API token'),
                help: Provider.t('In Cloudflare, open My Profile › API Tokens and create a custom token with Zone › Zone › Read, Zone › DNS › Edit and Zone › Cache Purge › Purge, for the zones ServerOS may change. Add Account › Load Balancing: Monitors and Pools › Edit and Zone › Load Balancers › Edit to manage Cloudflare Load Balancers too.'),
                link: 'https://dash.cloudflare.com/profile/api-tokens',
                linkLabel: Provider.t('Open Cloudflare API tokens'),
                placeholder: Provider.t('Paste the token'),
                rules: ['required', 'string', 'min:20', 'max:200', 'regex:/^\\S+$/'],
            }),
        ];
    }

    capabilities(): Capability[] {
        return [Capability.Dns, Capability.PurgeCache, Capability.LoadBalancers];
    }

    async verify(credentials: Record<string, string>): Promise<ConnectedAccount> {
        const client = new CloudflareClient(credentials.token ?? '');
        const token = asRecord((await client.get('user/tokens/verify')).result ?? []);
        const status = token.status ?? 'active';
        if (status !== 'active') {
            throw new IntegrationFailed(
                status === 'expired'
                    ? Provider.t('This token has expired. Make a new one in Cloudflare and connect it.')
                    : Provider.t('This token is turned off in Cloudflare. Turn it on there, or make a new one.'),
                IntegrationFailed.CREDENTIALS,
            );
        }

        const zones = await CloudflareProvider.zonesFrom(client);
        await Cache.put(CloudflareProvider.zonesKey(credentials), zones as unknown as Record<string, unknown>[], now().addMinutes(ZONES_MINUTES));
        const account = zones.map((z) => z.account).find((a) => a !== null && a !== '') ?? (await CloudflareProvider.accountName(client));

        return new ConnectedAccount(account ?? 'Cloudflare', { account, zones: zones.length });
    }

    override async summary(integration: Integration): Promise<string> {
        const count = Math.trunc(Number(integration.meta?.zones ?? 0)) || 0;
        return count === 1 ? Provider.t('1 zone') : Provider.t(':count zones', { count });
    }

    override async facts(integration: Integration): Promise<{ label: string; value: string }[]> {
        const facts: { label: string; value: string }[] = [];
        if (typeof integration.meta?.account === 'string') facts.push({ label: Provider.t('Account'), value: integration.meta.account });
        facts.push({ label: Provider.t('Zones'), value: String(Math.trunc(Number(integration.meta?.zones ?? 0)) || 0) });
        facts.push({ label: Provider.t('Records ServerOS manages'), value: String(await IntegrationDnsRecord.query().where('integration_id', integration.id).count()) });

        return facts;
    }

    /** The account's zones, from a short cache. @throws IntegrationFailed */
    async zones(integration: Integration, fresh = false): Promise<Zone[]> {
        const key = CloudflareProvider.zonesKey(integration.credentials ?? {});
        if (fresh) await Cache.forget(key);

        return (await Cache.remember(key, now().addMinutes(ZONES_MINUTES), async () => CloudflareProvider.zonesFrom(this.client(integration)))) as Zone[];
    }

    client(integration: Integration): CloudflareClient {
        return new CloudflareClient(integration.credential('token'));
    }

    private static zonesKey(credentials: Record<string, string>): string {
        return 'integrations:cloudflare:zones:' + Integration.fingerprintOf('cloudflare', credentials);
    }

    private static async zonesFrom(client: CloudflareClient): Promise<Zone[]> {
        const zones: Zone[] = [];
        for (const zone of await client.all('zones')) {
            if (typeof zone.id === 'string' && typeof zone.name === 'string') {
                const account = asRecord(zone.account).name;
                const accountId = asRecord(zone.account).id;
                zones.push({
                    id: zone.id,
                    name: zone.name.toLowerCase(),
                    status: String(zone.status ?? 'active'),
                    account: typeof account === 'string' ? account : null,
                    account_id: typeof accountId === 'string' ? accountId : null,
                });
            }
        }
        zones.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

        return zones;
    }

    private static async accountName(client: CloudflareClient): Promise<string | null> {
        let name: unknown;
        try {
            name = asRecord(asList((await client.get('accounts', { per_page: 1 })).result ?? [])[0]).name ?? null;
        } catch (e) {
            if (e instanceof IntegrationFailed) return null;
            throw e;
        }

        return typeof name === 'string' && name !== '' ? name : null;
    }
}
