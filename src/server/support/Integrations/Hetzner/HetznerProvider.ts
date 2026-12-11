/**
 * App\Support\Integrations\Hetzner\HetznerProvider: Hetzner Cloud projects, their servers,
 * actions and snapshots.
 *
 *   await new HetznerProvider().servers(integration);
 */
import { Cache } from '@/server/laravel/cache';
import { now } from '@/server/laravel/clock';
import { floatval, intval, strval } from '@/server/laravel/php';
import type { Integration } from '@/server/models/Integration';
import { Capability } from '../Capability';
import { compareSearch, ctypeDigitOrString, dig, isArrayValue, isset, rawurlencode, row, rows, type Row, searchIndex, spaceship, strcmp, values, versionCompare } from '../cloud';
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
import { type ServerPrice, ServerType } from '../Servers/ServerType';
import { Snapshot } from '../Servers/Snapshot';
import { SshKey } from '../Servers/SshKey';
import { StartedServer } from '../Servers/StartedServer';
import { HetznerClient } from './HetznerClient';
import type { LoadBalancerSpec } from '../LoadBalancers/LoadBalancerSpec';
import type { LoadBalancerTarget } from '../LoadBalancers/LoadBalancerTarget';
import type { ManagesLoadBalancers } from '../LoadBalancers/ManagesLoadBalancers';
import { ProvisionedLoadBalancer } from '../LoadBalancers/ProvisionedLoadBalancer';

const SYSTEMS = ['ubuntu', 'debian'];

const LABELS = { 'managed-by': 'serveros' };

export class HetznerProvider extends Provider implements ManagesLoadBalancers, ManagesServers {
    override readonly contracts: readonly ProviderContract[] = ['ManagesLoadBalancers', 'ManagesServers'];

    key(): string {
        return 'hetzner';
    }

    name(): string {
        return 'Hetzner Cloud';
    }

    fields(): ConnectField[] {
        return [
            new ConnectField({
                key: 'token',
                label: Provider.t('API token'),
                help: Provider.t('In the Hetzner Console, open the project, then Security › API tokens, and generate a token with Read & Write.'),
                link: 'https://console.hetzner.com/projects',
                linkLabel: Provider.t('Open the Hetzner Console'),
                placeholder: Provider.t('Paste the token'),
                rules: ['required', 'string', 'min:20', 'max:200', 'regex:/^\\S+$/'],
            }),
        ];
    }

    capabilities(): Capability[] {
        return [Capability.Servers, Capability.CreateServers, Capability.Resize, Capability.Power, Capability.Snapshots, Capability.DeleteServers, Capability.LoadBalancers];
    }

    async verify(credentials: Record<string, string>): Promise<ConnectedAccount> {
        const body = await new HetznerClient(credentials.token ?? '').get('servers', { per_page: 1 });
        const servers = dig(body, 'meta', 'pagination', 'total_entries') ?? Object.keys(row(body.servers)).length;

        return new ConnectedAccount('Hetzner Cloud', { servers: intval(servers) });
    }

    override async summary(integration: Integration): Promise<string> {
        const count = intval(integration.meta?.servers ?? 0);
        return count === 1 ? Provider.t('1 server') : Provider.t(':count servers', { count });
    }

    override async facts(integration: Integration): Promise<{ label: string; value: string }[]> {
        return [{ label: Provider.t('Servers in the project'), value: String(intval(integration.meta?.servers ?? 0)) }];
    }

    async servers(integration: Integration): Promise<Server[]> {
        return (await this.client(integration).all('servers', 'servers')).map((server) => this.toServer(server));
    }

    async server(integration: Integration, id: string): Promise<Server | null> {
        let body: Row;
        try {
            body = await this.client(integration).get('servers/' + rawurlencode(id));
        } catch (e) {
            if (e instanceof IntegrationFailed && e.reason === IntegrationFailed.NOT_FOUND) return null;
            throw e;
        }

        return isArrayValue(body.server) ? this.toServer(body.server) : null;
    }

    async plans(integration: Integration): Promise<ServerPlans> {
        return ServerPlans.fromArray(
            await Cache.remember<Row>(`integrations:${integration.id}:plans`, now().addMinutes(10), async () => {
                const client = this.client(integration);

                const locations = (await client.all('locations', 'locations')).map(
                    (l) => new ServerLocation(strval(l.name ?? ''), strval(l.city ?? l.name ?? ''), strval(l.country ?? ''), isset(l.network_zone) ? strval(l.network_zone) : null),
                );

                const types: ServerType[] = [];
                for (const type of await client.all('server_types', 'server_types')) {
                    const made = this.toType(type);
                    if (made !== null) types.push(made);
                }
                types.sort((a, b) => spaceship([a.architecture !== 'x86', a.cpu, a.cores, a.memoryGb], [b.architecture !== 'x86', b.cpu, b.cores, b.memoryGb]));

                const images: Row[] = [];
                for (const image of await client.all('images', 'images', { type: 'system', status: 'available' })) {
                    if (SYSTEMS.includes(image.os_flavor as string) && typeof image.name === 'string' && (image.deprecation ?? null) === null) {
                        images.push(image);
                    }
                }

                const keys = (await client.all('ssh_keys', 'ssh_keys')).map((k) => new SshKey(strval(k.id ?? ''), strval(k.name ?? ''), isset(k.fingerprint) ? strval(k.fingerprint) : null));
                const currency = dig(await client.get('pricing'), 'pricing', 'currency') ?? 'EUR';

                return new ServerPlans(locations, types, this.toImages(images), keys, typeof currency === 'string' ? currency : 'EUR').toArray();
            }),
        );
    }

    async create(integration: Integration, server: NewServer, userData: string): Promise<StartedServer> {
        const body = await this.client(integration).post('servers', {
            name: server.name,
            location: server.location,
            server_type: server.type,
            image: server.image,
            user_data: userData,
            start_after_create: true,
            ssh_keys: server.keys.map(ctypeDigitOrString),
            public_net: { enable_ipv4: true, enable_ipv6: true },
            labels: LABELS,
        });

        if (!isArrayValue(body.server)) {
            throw new IntegrationFailed(Provider.t('Hetzner didn’t say which server it made. Check the Hetzner Console before trying again.'));
        }

        return new StartedServer(this.toServer(body.server), this.actionId(body));
    }

    async resizeTypes(integration: Integration, server: Server): Promise<ServerType[]> {
        const plans = await this.plans(integration);
        const current = plans.type(server.type);

        return plans.types.filter(
            (type) =>
                type.name !== server.type &&
                type.locations.includes(server.location) &&
                type.architecture === (current?.architecture ?? server.architecture ?? type.architecture) &&
                type.storage === (current?.storage ?? type.storage) &&
                type.diskGb >= server.diskGb,
        );
    }

    async resize(integration: Integration, id: string, type: string, growDisk: boolean): Promise<string | null> {
        return this.act(integration, id, 'change_type', { server_type: type, upgrade_disk: growDisk });
    }

    rules(): ServerRules {
        return new ServerRules({ resizeNeedsPowerOff: true });
    }

    async shutdown(integration: Integration, id: string): Promise<string | null> {
        return this.act(integration, id, 'shutdown');
    }

    async powerOff(integration: Integration, id: string): Promise<string | null> {
        return this.act(integration, id, 'poweroff');
    }

    async powerOn(integration: Integration, id: string): Promise<string | null> {
        return this.act(integration, id, 'poweron');
    }

    async reboot(integration: Integration, id: string): Promise<string | null> {
        return this.act(integration, id, 'reboot');
    }

    async powerCycle(integration: Integration, id: string): Promise<string | null> {
        return this.act(integration, id, 'reset');
    }

    async action(integration: Integration, actionId: string): Promise<ActionState> {
        const action = row((await this.client(integration).get('actions/' + rawurlencode(actionId))).action ?? []);
        const error = dig(action, 'error', 'message');

        switch (action.status ?? null) {
            case 'success':
                return new ActionState(ActionState.DONE, null, 100);
            case 'error':
                return new ActionState(ActionState.FAILED, typeof error === 'string' ? error : Provider.t('Hetzner couldn’t finish it.'));
            default:
                return new ActionState(ActionState.RUNNING, null, isset(action.progress) ? intval(action.progress) : null);
        }
    }

    async snapshots(integration: Integration, serverId: string): Promise<Snapshot[]> {
        const snapshots: Snapshot[] = [];
        for (const image of await this.client(integration).all('images', 'images', { type: 'snapshot', sort: 'created:desc' })) {
            if (strval(dig(image, 'created_from', 'id') ?? '') === serverId) snapshots.push(this.toSnapshot(image));
        }

        return snapshots;
    }

    async snapshot(integration: Integration, serverId: string, name: string): Promise<Snapshot> {
        const body = await this.client(integration).post('servers/' + rawurlencode(serverId) + '/actions/create_image', {
            description: name,
            type: 'snapshot',
            labels: LABELS,
        });

        return this.toSnapshot(row(body.image ?? []));
    }

    async deleteSnapshot(integration: Integration, snapshotId: string): Promise<void> {
        await this.client(integration).delete('images/' + rawurlencode(snapshotId));
    }

    async delete(integration: Integration, id: string): Promise<void> {
        await this.client(integration).delete('servers/' + rawurlencode(id));
    }

    private client(integration: Integration): HetznerClient {
        return new HetznerClient(integration.credential('token'));
    }

    private async act(integration: Integration, id: string, action: string, body: Row = {}): Promise<string | null> {
        return this.actionId(await this.client(integration).post('servers/' + rawurlencode(id) + '/actions/' + action, body));
    }

    private actionId(body: Row): string | null {
        const id = dig(body, 'action', 'id');
        return (typeof id === 'number' && Number.isInteger(id)) || typeof id === 'string' ? String(id) : null;
    }

    private toServer(s: Row): Server {
        const type = row(s.server_type ?? []);
        const location = row(s.location ?? dig(s, 'datacenter', 'location') ?? []);
        const ipv4 = dig(s, 'public_net', 'ipv4', 'ip');
        const ipv6 = dig(s, 'public_net', 'ipv6', 'ip');

        return new Server(
            strval(s.id ?? ''),
            strval(s.name ?? ''),
            HetznerProvider.status(s.status),
            strval(type.name ?? ''),
            strval(type.description ?? type.name ?? ''),
            intval(type.cores ?? 0),
            floatval(type.memory ?? 0),
            intval(s.primary_disk_size ?? type.disk ?? 0),
            strval(location.name ?? ''),
            isset(location.city) ? strval(location.city) : null,
            isset(location.country) ? strval(location.country) : null,
            typeof ipv4 === 'string' ? ipv4 : null,
            typeof ipv6 === 'string' ? ipv6 : null,
            isset(type.architecture) ? strval(type.architecture) : null,
            isset(s.created) ? strval(s.created) : null,
        );
    }

    private static status(status: unknown): string {
        switch (status ?? null) {
            case 'running':
                return 'running';
            case 'initializing':
            case 'starting':
                return 'starting';
            case 'stopping':
                return 'stopping';
            case 'off':
                return 'off';
            case 'deleting':
                return 'deleting';
            default:
                return 'other';
        }
    }

    private toType(type: Row): ServerType | null {
        if ((type.deprecation ?? null) !== null || (type.deprecated ?? false) === true) return null;

        const prices: Record<string, ServerPrice> = {};
        for (const price of values(type.prices)) {
            if (isArrayValue(price) && typeof price.location === 'string') {
                prices[price.location] = {
                    monthly: floatval(dig(price, 'price_monthly', 'gross') ?? 0),
                    hourly: floatval(dig(price, 'price_hourly', 'gross') ?? 0),
                };
            }
        }

        let locations: string[] = [];
        if (type.locations !== null && typeof type.locations === 'object') {
            for (const location of values(type.locations)) {
                if (isArrayValue(location) && typeof location.name === 'string' && (location.available ?? true) !== false && (location.deprecation ?? null) === null) {
                    locations.push(location.name);
                }
            }
        } else {
            locations = Object.keys(prices);
        }
        locations = locations.filter((name) => prices[name] !== undefined);
        if (locations.length === 0) return null;

        return new ServerType(
            strval(type.name ?? ''),
            strval(type.description ?? type.name ?? ''),
            intval(type.cores ?? 0),
            floatval(type.memory ?? 0),
            intval(type.disk ?? 0),
            strval(type.cpu_type ?? 'shared'),
            strval(type.architecture ?? 'x86'),
            strval(type.storage_type ?? 'local'),
            locations,
            prices,
        );
    }

    /** Ubuntu first, newest first, with the newest Ubuntu LTS picked. */
    private toImages(images: Row[]): ServerImage[] {
        images.sort(
            (a, b) =>
                compareSearch(searchIndex(a.os_flavor, SYSTEMS), searchIndex(b.os_flavor, SYSTEMS)) ||
                versionCompare(strval(b.os_version ?? '0'), strval(a.os_version ?? '0')) ||
                strcmp(strval(a.architecture ?? ''), strval(b.architecture ?? '')),
        );

        const lts: Record<string, string> = {};
        for (const image of images) {
            const arch = strval(image.architecture ?? 'x86');
            const m = /^(\d+)\.04$/.exec(strval(image.os_version ?? ''));
            if (lts[arch] === undefined && image.os_flavor === 'ubuntu' && m !== null && intval(m[1]) % 2 === 0) {
                lts[arch] = strval(image.name);
            }
        }

        return images.map(
            (image) =>
                new ServerImage(
                    strval(image.name),
                    strval(image.description ?? image.name),
                    strval(image.os_flavor),
                    isset(image.os_version) ? strval(image.os_version) : null,
                    strval(image.architecture ?? 'x86'),
                    (lts[strval(image.architecture ?? 'x86')] ?? null) === image.name,
                ),
        );
    }

    private toSnapshot(image: Row): Snapshot {
        return new Snapshot(
            strval(image.id ?? ''),
            strval(image.description ?? ''),
            strval(image.status ?? 'creating'),
            isset(image.image_size) ? floatval(image.image_size) : null,
            isset(image.disk_size) ? intval(image.disk_size) : null,
            isset(image.created) ? strval(image.created) : null,
        );
    }

    async loadBalancerRegions(integration: Integration): Promise<{ id: string; name: string }[]> {
        const locations = await this.client(integration).all('locations', 'locations');

        return locations
            .filter((loc) => typeof loc.name === 'string')
            .map((loc) => ({ id: String(loc.name), name: (strval(loc.city ?? loc.name) + ' (' + String(loc.name) + ')').trim() }));
    }

    async createLoadBalancer(integration: Integration, spec: LoadBalancerSpec): Promise<ProvisionedLoadBalancer> {
        const client = this.client(integration);
        const service = this.hetznerService(spec);
        const body = await client.post('load_balancers', {
            name: spec.name,
            load_balancer_type: spec.type ?? 'lb11',
            location: spec.region,
            algorithm: { type: 'round_robin' },
            labels: LABELS,
            public_interface: true,
            services: [service],
            targets: spec.targets.map((t) => this.hetznerTarget(t)),
        });
        const lb = isArrayValue(body.load_balancer) ? body.load_balancer : {};
        if (!isset(lb.id)) throw new IntegrationFailed(Provider.t('Hetzner didn’t say which load balancer it made.'));
        const ip = dig(lb, 'public_net', 'ipv4', 'ip');

        return new ProvisionedLoadBalancer(strval(lb.id), spec.region, typeof ip === 'string' ? ip : null);
    }

    async syncLoadBalancer(
        integration: Integration,
        externalId: string,
        spec: LoadBalancerSpec,
        _poolId: string | null = null,
        _monitorId: string | null = null,
        _meta: Record<string, unknown> = {},
    ): Promise<ProvisionedLoadBalancer> {
        const client = this.client(integration);
        const path = 'load_balancers/' + rawurlencode(externalId);
        let body: Row;
        try {
            body = await client.get(path);
        } catch (e) {
            if (e instanceof IntegrationFailed && e.reason === IntegrationFailed.NOT_FOUND) return this.createLoadBalancer(integration, spec);
            throw e;
        }
        const lb = isArrayValue(body.load_balancer) ? body.load_balancer : {};

        const keyOf = (target: Row): string | null => {
            if (target.type === 'server') return isset(dig(target, 'server', 'id')) ? 'server:' + strval(dig(target, 'server', 'id')) : null;
            if (target.type === 'ip') return isset(dig(target, 'ip', 'ip')) ? 'ip:' + strval(dig(target, 'ip', 'ip')) : null;
            return null;
        };

        const have = new Map<string, Row>();
        for (const target of rows(lb.targets)) {
            const k = keyOf(target);
            if (k !== null) have.set(k, target);
        }

        const want = new Map<string, Row>();
        for (const target of spec.targets) {
            const payload = this.hetznerTarget(target);
            const k = keyOf(payload);
            if (k !== null) want.set(k, payload);
        }

        for (const [k, payload] of want) {
            if (!have.has(k)) await client.post(path + '/actions/add_target', payload);
        }
        for (const [k, payload] of have) {
            if (want.has(k)) continue;
            const remove =
                payload.type === 'server'
                    ? { type: 'server', server: { id: intval(dig(payload, 'server', 'id') ?? 0) } }
                    : { type: 'ip', ip: { ip: strval(dig(payload, 'ip', 'ip') ?? '') } };
            await client.post(path + '/actions/remove_target', remove);
        }

        // The service follows the spec too: its health check path, domain
        // and protocol change with the deploy and the load balancer setting.
        const wantService = this.hetznerService(spec);
        const haveService = rows(lb.services).find((service) => intval(service.listen_port ?? 0) === spec.listenPort);
        if (haveService === undefined) {
            await client.post(path + '/actions/add_service', wantService);
        } else if (
            (haveService.protocol ?? null) !== wantService.protocol ||
            intval(haveService.destination_port ?? 0) !== wantService.destination_port ||
            dig(haveService, 'health_check', 'protocol') !== wantService.health_check.protocol ||
            dig(haveService, 'health_check', 'http', 'path') !== (dig(wantService, 'health_check', 'http', 'path') ?? null) ||
            dig(haveService, 'health_check', 'http', 'domain') !== (dig(wantService, 'health_check', 'http', 'domain') ?? null)
        ) {
            await client.post(path + '/actions/update_service', wantService);
        }

        const ip = dig(lb, 'public_net', 'ipv4', 'ip');

        return new ProvisionedLoadBalancer(externalId, spec.region, typeof ip === 'string' ? ip : null);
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

    private hetznerService(spec: LoadBalancerSpec): {
        protocol: string;
        listen_port: number;
        destination_port: number;
        proxyprotocol: boolean;
        health_check: { protocol: string; port: number; interval: number; timeout: number; retries: number; http?: Row };
    } {
        const protocol = spec.protocol === 'tcp' ? 'tcp' : 'http';
        const health: { protocol: string; port: number; interval: number; timeout: number; retries: number; http?: Row } = {
            protocol,
            port: spec.healthPort,
            interval: 15,
            timeout: 10,
            retries: 3,
        };
        if (protocol === 'http') {
            health.http = Object.fromEntries(
                Object.entries({ domain: spec.hostname, path: spec.healthPath, status_codes: ['2??', '3??'] }).filter(([, v]) => v !== null),
            );
        }

        return { protocol, listen_port: spec.listenPort, destination_port: spec.targetPort, proxyprotocol: false, health_check: health };
    }

    private hetznerTarget(target: LoadBalancerTarget): Row {
        if (target.providerServerId !== null && /^\d+$/.test(target.providerServerId)) {
            return { type: 'server', server: { id: Number(target.providerServerId) }, use_private_ip: false };
        }

        return { type: 'ip', ip: { ip: target.address } };
    }
}
