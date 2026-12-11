/**
 * App\Support\Integrations\DigitalOcean\DigitalOceanProvider: DigitalOcean teams, their
 * droplets, droplet actions and snapshots.
 *
 *   await new DigitalOceanProvider().servers(integration);
 */
import { Cache } from '@/server/laravel/cache';
import { now } from '@/server/laravel/clock';
import { floatval, intval, strval, trim } from '@/server/laravel/php';
import type { Integration } from '@/server/models/Integration';
import { Capability } from '../Capability';
import {
    compareSearch,
    ctypeDigitOrString,
    dig,
    fillKeys,
    isArrayValue,
    isset,
    phpRound,
    rawurlencode,
    row,
    type Row,
    searchIndex,
    spaceship,
    strcmp,
    values,
    versionCompare,
} from '../cloud';
import { ConnectedAccount } from '../ConnectedAccount';
import { ConnectField } from '../ConnectField';
import { IntegrationFailed } from '../IntegrationFailed';
import { Provider, type ProviderContract } from '../Provider';
import { ActionState } from '../Servers/ActionState';
import type { ManagesServers } from '../Servers/ManagesServers';
import type { NewServer } from '../Servers/NewServer';
import { Server } from '../Servers/Server';
import { ServerImage } from '../Servers/ServerImage';
import { ServerLocation } from '../Servers/ServerLocation';
import { ServerPlans } from '../Servers/ServerPlans';
import { ServerRules } from '../Servers/ServerRules';
import { ServerType } from '../Servers/ServerType';
import { Snapshot } from '../Servers/Snapshot';
import { SshKey } from '../Servers/SshKey';
import { StartedServer } from '../Servers/StartedServer';
import { DigitalOceanClient } from './DigitalOceanClient';
import type { LoadBalancerSpec } from '../LoadBalancers/LoadBalancerSpec';
import type { LoadBalancerTarget } from '../LoadBalancers/LoadBalancerTarget';
import type { ManagesLoadBalancers } from '../LoadBalancers/ManagesLoadBalancers';
import { ProvisionedLoadBalancer } from '../LoadBalancers/ProvisionedLoadBalancer';

const SYSTEMS = ['ubuntu', 'debian'];

const COUNTRIES: Record<string, string> = { nyc: 'US', sfo: 'US', atl: 'US', ams: 'NL', sgp: 'SG', lon: 'GB', fra: 'DE', tor: 'CA', blr: 'IN', syd: 'AU' };

const PENDING = 'action-';

export class DigitalOceanProvider extends Provider implements ManagesLoadBalancers, ManagesServers {
    override readonly contracts: readonly ProviderContract[] = ['ManagesLoadBalancers', 'ManagesServers'];

    key(): string {
        return 'digitalocean';
    }

    name(): string {
        return 'DigitalOcean';
    }

    fields(): ConnectField[] {
        return [
            new ConnectField({
                key: 'token',
                label: Provider.t('API token'),
                help: Provider.t('In the DigitalOcean Control Panel, open API › Tokens and generate a token with Full Access, or with custom scopes that can read and write droplets.'),
                link: 'https://cloud.digitalocean.com/account/api/tokens',
                linkLabel: Provider.t('Open DigitalOcean'),
                placeholder: Provider.t('Paste the token'),
                rules: ['required', 'string', 'min:20', 'max:200', 'regex:/^\\S+$/'],
            }),
        ];
    }

    capabilities(): Capability[] {
        return [Capability.Servers, Capability.CreateServers, Capability.Resize, Capability.Power, Capability.Snapshots, Capability.DeleteServers, Capability.LoadBalancers];
    }

    override describe(capability: Capability): string {
        if (capability === Capability.Resize) {
            return Provider.t('Moves a linked machine to another droplet size. Change only CPU and RAM to keep the way back, or grow the disk for good.');
        }
        return super.describe(capability);
    }

    async verify(credentials: Record<string, string>): Promise<ConnectedAccount> {
        const client = new DigitalOceanClient(credentials.token ?? '');
        const account = row((await client.get('account')).account ?? []);
        const droplets = await client.get('droplets', { per_page: 1 });
        const teamName = dig(account, 'team', 'name');
        const team = typeof teamName === 'string' && teamName !== '' ? teamName : null;

        return new ConnectedAccount(team ?? 'DigitalOcean', {
            team,
            email: typeof account.email === 'string' ? account.email : null,
            servers: intval(dig(droplets, 'meta', 'total') ?? values(droplets.droplets).length),
            droplet_limit: isset(account.droplet_limit) ? intval(account.droplet_limit) : null,
        });
    }

    override async summary(integration: Integration): Promise<string> {
        const count = intval(integration.meta?.servers ?? 0);
        return count === 1 ? Provider.t('1 server') : Provider.t(':count servers', { count });
    }

    override async facts(integration: Integration): Promise<{ label: string; value: string }[]> {
        const meta = integration.meta ?? {};

        return [
            typeof meta.team === 'string' ? { label: Provider.t('Team'), value: meta.team } : null,
            typeof meta.email === 'string' ? { label: Provider.t('Email'), value: meta.email } : null,
            { label: Provider.t('Droplets'), value: String(intval(meta.servers ?? 0)) },
            isset(meta.droplet_limit) ? { label: Provider.t('Droplet limit'), value: String(intval(meta.droplet_limit)) } : null,
        ].filter((fact): fact is { label: string; value: string } => fact !== null);
    }

    async servers(integration: Integration): Promise<Server[]> {
        return (await this.client(integration).all('droplets', 'droplets')).map((droplet) => this.toServer(droplet));
    }

    async server(integration: Integration, id: string): Promise<Server | null> {
        let body: Row;
        try {
            body = await this.client(integration).get('droplets/' + rawurlencode(id));
        } catch (e) {
            if (e instanceof IntegrationFailed && e.reason === IntegrationFailed.NOT_FOUND) return null;
            throw e;
        }

        return isArrayValue(body.droplet) ? this.toServer(body.droplet) : null;
    }

    async plans(integration: Integration): Promise<ServerPlans> {
        return ServerPlans.fromArray(
            await Cache.remember<Row>(`integrations:${integration.id}:plans`, now().addMinutes(10), async () => {
                const client = this.client(integration);

                const locations: ServerLocation[] = [];
                for (const region of await client.all('regions', 'regions')) {
                    if ((region.available ?? false) === true && typeof region.slug === 'string') {
                        locations.push(this.toLocation(region));
                    }
                }
                const open = locations.map((l) => l.name);

                const types: ServerType[] = [];
                for (const size of await client.all('sizes', 'sizes')) {
                    const made = this.toType(size, open);
                    if (made !== null) types.push(made);
                }
                types.sort((a, b) => spaceship([a.cpu !== 'shared', a.cores, a.memoryGb, a.diskGb, a.name], [b.cpu !== 'shared', b.cores, b.memoryGb, b.diskGb, b.name]));

                const images: Row[] = [];
                for (const image of await client.all('images', 'images', { type: 'distribution' })) {
                    if (SYSTEMS.includes(strval(image.distribution ?? '').toLowerCase()) && typeof image.slug === 'string' && (image.status ?? 'available') === 'available') {
                        images.push(image);
                    }
                }

                const keys = (await client.all('account/keys', 'ssh_keys')).map((k) => new SshKey(strval(k.id ?? ''), strval(k.name ?? ''), isset(k.fingerprint) ? strval(k.fingerprint) : null));

                return new ServerPlans(locations, types, this.toImages(images), keys, 'USD').toArray();
            }),
        );
    }

    async create(integration: Integration, server: NewServer, userData: string): Promise<StartedServer> {
        const body = await this.client(integration).post('droplets', {
            name: server.name,
            region: server.location,
            size: server.type,
            image: server.image,
            ssh_keys: server.keys.map(ctypeDigitOrString),
            ipv6: true,
            backups: false,
            user_data: userData,
        });

        if (!isArrayValue(body.droplet)) {
            throw new IntegrationFailed(Provider.t('DigitalOcean didn’t say which droplet it made. Check the DigitalOcean Control Panel before trying again.'));
        }

        let action: string | null = null;
        for (const link of values(dig(body, 'links', 'actions'))) {
            if (isArrayValue(link) && ((typeof link.id === 'number' && Number.isInteger(link.id)) || typeof link.id === 'string')) {
                action = String(link.id);
                break;
            }
        }

        return new StartedServer(this.toServer(body.droplet), action);
    }

    // A droplet's disk never shrinks, so it can only move to sizes with a disk at least as big.
    async resizeTypes(integration: Integration, server: Server): Promise<ServerType[]> {
        return (await this.plans(integration)).types.filter((type) => type.name !== server.type && type.locations.includes(server.location) && type.diskGb >= server.diskGb);
    }

    async resize(integration: Integration, id: string, type: string, growDisk: boolean): Promise<string | null> {
        return this.act(integration, id, 'resize', { size: type, disk: growDisk });
    }

    rules(): ServerRules {
        return new ServerRules({ resizeNeedsPowerOff: true });
    }

    async shutdown(integration: Integration, id: string): Promise<string | null> {
        return this.act(integration, id, 'shutdown');
    }

    async powerOff(integration: Integration, id: string): Promise<string | null> {
        return this.act(integration, id, 'power_off');
    }

    async powerOn(integration: Integration, id: string): Promise<string | null> {
        return this.act(integration, id, 'power_on');
    }

    async reboot(integration: Integration, id: string): Promise<string | null> {
        return this.act(integration, id, 'reboot');
    }

    async powerCycle(integration: Integration, id: string): Promise<string | null> {
        return this.act(integration, id, 'power_cycle');
    }

    async action(integration: Integration, actionId: string): Promise<ActionState> {
        const action = row((await this.client(integration).get('actions/' + rawurlencode(actionId))).action ?? []);

        switch (action.status ?? null) {
            case 'completed':
                return new ActionState(ActionState.DONE, null, 100);
            case 'errored':
                return new ActionState(ActionState.FAILED, Provider.t('DigitalOcean couldn’t finish it.'));
            default:
                return new ActionState(ActionState.RUNNING);
        }
    }

    async snapshots(integration: Integration, serverId: string): Promise<Snapshot[]> {
        const client = this.client(integration);
        const path = 'droplets/' + rawurlencode(serverId);

        const taking: Snapshot[] = [];
        for (const action of values((await client.get(path + '/actions', { per_page: 20 })).actions)) {
            if (isArrayValue(action) && (action.type ?? null) === 'snapshot' && (action.status ?? null) === 'in-progress') {
                taking.push(new Snapshot(PENDING + strval(action.id ?? ''), '', 'creating', null, null, isset(action.started_at) ? strval(action.started_at) : null));
            }
        }

        const done = (await client.all(path + '/snapshots', 'snapshots')).map(
            (s) =>
                new Snapshot(
                    strval(s.id ?? ''),
                    strval(s.name ?? ''),
                    'available',
                    isset(s.size_gigabytes) ? floatval(s.size_gigabytes) : null,
                    isset(s.min_disk_size) ? intval(s.min_disk_size) : null,
                    isset(s.created_at) ? strval(s.created_at) : null,
                ),
        );
        done.sort((a, b) => strcmp(b.createdAt ?? '', a.createdAt ?? ''));

        return [...taking, ...done];
    }

    // DigitalOcean only lists a snapshot once it's taken, so until then it's the action taking it.
    async snapshot(integration: Integration, serverId: string, name: string): Promise<Snapshot> {
        const action = await this.act(integration, serverId, 'snapshot', { name });

        return new Snapshot(PENDING + (action ?? ''), name, 'creating', null, null, now().toIso8601String());
    }

    async deleteSnapshot(integration: Integration, snapshotId: string): Promise<void> {
        await this.client(integration).delete('snapshots/' + rawurlencode(snapshotId));
    }

    async delete(integration: Integration, id: string): Promise<void> {
        await this.client(integration).delete('droplets/' + rawurlencode(id));
    }

    private client(integration: Integration): DigitalOceanClient {
        return new DigitalOceanClient(integration.credential('token'));
    }

    private async act(integration: Integration, id: string, type: string, body: Row = {}): Promise<string | null> {
        const response = await this.client(integration).post('droplets/' + rawurlencode(id) + '/actions', { type, ...body });
        const actionId = dig(response, 'action', 'id');

        return (typeof actionId === 'number' && Number.isInteger(actionId)) || typeof actionId === 'string' ? String(actionId) : null;
    }

    private toServer(d: Row): Server {
        const size = row(d.size ?? []);
        const location = this.toLocation(row(d.region ?? []));
        const v6 = this.address(d, 'v6');

        return new Server(
            strval(d.id ?? ''),
            strval(d.name ?? ''),
            d.status === 'active' ? 'running' : d.status === 'new' ? 'starting' : d.status === 'off' ? 'off' : 'other',
            strval(d.size_slug ?? size.slug ?? ''),
            strval(d.size_slug ?? size.slug ?? ''),
            intval(d.vcpus ?? size.vcpus ?? 0),
            phpRound(floatval(d.memory ?? size.memory ?? 0) / 1024, 2),
            intval(d.disk ?? size.disk ?? 0),
            location.name,
            location.city !== '' ? location.city : null,
            location.country !== '' ? location.country : null,
            this.address(d, 'v4'),
            v6 === null ? null : v6 + '/124',
            'x86',
            isset(d.created_at) ? strval(d.created_at) : null,
        );
    }

    private address(droplet: Row, family: string): string | null {
        for (const network of values(dig(droplet, 'networks', family))) {
            if (isArrayValue(network) && (network.type ?? null) === 'public' && typeof network.ip_address === 'string') {
                return network.ip_address;
            }
        }

        return null;
    }

    private toLocation(region: Row): ServerLocation {
        const slug = strval(region.slug ?? '');

        return new ServerLocation(slug, trim(strval(region.name ?? slug).replace(/\s*\d+$/, '')), COUNTRIES[slug.slice(0, 3)] ?? '');
    }

    /** @param open regions that take new droplets */
    private toType(size: Row, open: string[]): ServerType | null {
        const slug = strval(size.slug ?? '');
        if (slug === '' || (size.available ?? false) !== true || slug.startsWith('gpu-') || isset(size.gpu_info)) return null;

        const regions = values(size.regions ?? []).map(strval);
        const locations = regions.filter((region) => open.includes(region));
        if (locations.length === 0) return null;
        const price = { monthly: floatval(size.price_monthly ?? 0), hourly: floatval(size.price_hourly ?? 0) };

        return new ServerType(
            slug,
            slug,
            intval(size.vcpus ?? 0),
            phpRound(floatval(size.memory ?? 0) / 1024, 2),
            intval(size.disk ?? 0),
            slug.startsWith('s-') ? 'shared' : 'dedicated',
            'x86',
            'local',
            locations,
            fillKeys(locations, price),
        );
    }

    /** Ubuntu first, newest first, with the newest Ubuntu LTS picked. */
    private toImages(images: Row[]): ServerImage[] {
        const os = (image: Row): string => strval(image.distribution ?? '').toLowerCase();
        const version = (image: Row): string => /^(\d+(?:\.\d+)?)/.exec(strval(image.name ?? ''))?.[1] ?? '0';
        images.sort((a, b) => compareSearch(searchIndex(os(a), SYSTEMS), searchIndex(os(b), SYSTEMS)) || versionCompare(version(b), version(a)));

        let lts: string | null = null;
        for (const image of images) {
            if (lts === null && os(image) === 'ubuntu' && strval(image.name ?? '').includes('LTS')) {
                lts = strval(image.slug);
            }
        }

        return images.map(
            (image) =>
                new ServerImage(
                    strval(image.slug),
                    trim(strval(image.distribution ?? '') + ' ' + strval(image.name ?? '')),
                    os(image),
                    version(image) === '0' ? null : version(image),
                    'x86',
                    image.slug === lts,
                ),
        );
    }

    async loadBalancerRegions(integration: Integration): Promise<{ id: string; name: string }[]> {
        const regions = (await this.client(integration).all('regions', 'regions')).filter((r) => Boolean(r.available ?? true));

        return regions.filter((r) => typeof r.slug === 'string').map((r) => ({ id: String(r.slug), name: strval(r.name ?? r.slug) }));
    }

    async createLoadBalancer(integration: Integration, spec: LoadBalancerSpec): Promise<ProvisionedLoadBalancer> {
        const dropletIds = this.dropletIds(spec.targets);
        if (dropletIds.length === 0) {
            throw new IntegrationFailed(Provider.t('DigitalOcean Load Balancers target droplets linked to this DigitalOcean account. Link the serving machines first.'));
        }
        const body = await this.client(integration).post('load_balancers', this.doLoadBalancerPayload(spec, dropletIds));
        const lb = isArrayValue(body.load_balancer) ? body.load_balancer : {};
        if (typeof lb.id !== 'string' || lb.id === '') throw new IntegrationFailed(Provider.t('DigitalOcean didn’t say which load balancer it made.'));

        return new ProvisionedLoadBalancer(lb.id, spec.region, typeof lb.ip === 'string' && lb.ip !== '' ? lb.ip : null);
    }

    async syncLoadBalancer(
        integration: Integration,
        externalId: string,
        spec: LoadBalancerSpec,
        _poolId: string | null = null,
        _monitorId: string | null = null,
        _meta: Record<string, unknown> = {},
    ): Promise<ProvisionedLoadBalancer> {
        const dropletIds = this.dropletIds(spec.targets);
        if (dropletIds.length === 0) {
            throw new IntegrationFailed(Provider.t('DigitalOcean Load Balancers target droplets linked to this DigitalOcean account. Link the serving machines first.'));
        }
        let body: Row;
        try {
            body = await this.client(integration).put('load_balancers/' + rawurlencode(externalId), this.doLoadBalancerPayload(spec, dropletIds));
        } catch (e) {
            if (e instanceof IntegrationFailed && e.reason === IntegrationFailed.NOT_FOUND) return this.createLoadBalancer(integration, spec);
            throw e;
        }
        const lb = isArrayValue(body.load_balancer) ? body.load_balancer : {};

        return new ProvisionedLoadBalancer(externalId, spec.region, typeof lb.ip === 'string' && lb.ip !== '' ? lb.ip : null);
    }

    async deleteLoadBalancer(
        integration: Integration,
        externalId: string,
        _region: string,
        _poolId: string | null = null,
        _monitorId: string | null = null,
        _meta: Record<string, unknown> = {},
    ): Promise<void> {
        try {
            await this.client(integration).delete('load_balancers/' + rawurlencode(externalId));
        } catch (e) {
            if (!(e instanceof IntegrationFailed) || e.reason !== IntegrationFailed.NOT_FOUND) throw e;
        }
    }

    private dropletIds(targets: LoadBalancerTarget[]): number[] {
        const ids: number[] = [];
        for (const target of targets) {
            if (target.providerServerId !== null && /^\d+$/.test(target.providerServerId)) ids.push(Number(target.providerServerId));
        }

        return [...new Set(ids)];
    }

    private doLoadBalancerPayload(spec: LoadBalancerSpec, dropletIds: number[]): Row {
        const proto = spec.protocol === 'tcp' ? 'tcp' : 'http';

        return {
            name: spec.name,
            region: spec.region,
            size_unit: 1,
            forwarding_rules: [
                {
                    entry_protocol: proto,
                    entry_port: spec.listenPort,
                    target_protocol: proto,
                    target_port: spec.targetPort,
                    tls_passthrough: false,
                },
            ],
            health_check: {
                protocol: proto,
                port: spec.healthPort,
                path: proto === 'http' ? spec.healthPath : '',
                check_interval_seconds: 15,
                response_timeout_seconds: 5,
                unhealthy_threshold: 3,
                healthy_threshold: 2,
            },
            droplet_ids: dropletIds,
        };
    }
}
