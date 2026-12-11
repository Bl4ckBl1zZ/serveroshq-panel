/**
 * App\Support\Integrations\Vultr\VultrProvider: Vultr accounts, their instances and the
 * account's snapshots. Vultr has no action objects: changes are followed by watching the
 * instance itself, so every method that starts something returns null.
 *
 *   await new VultrProvider().servers(integration);
 */
import { Cache } from '@/server/laravel/cache';
import { now } from '@/server/laravel/clock';
import { floatval, intval, strval, trim } from '@/server/laravel/php';
import type { Integration } from '@/server/models/Integration';
import { Capability } from '../Capability';
import {
    compareSearch,
    ctypeDigitOrString,
    fillKeys,
    firstToken,
    isArrayValue,
    isNumeric,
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
    dig,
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
import { VultrClient } from './VultrClient';
import type { LoadBalancerSpec } from '../LoadBalancers/LoadBalancerSpec';
import type { LoadBalancerTarget } from '../LoadBalancers/LoadBalancerTarget';
import type { ManagesLoadBalancers } from '../LoadBalancers/ManagesLoadBalancers';
import { ProvisionedLoadBalancer } from '../LoadBalancers/ProvisionedLoadBalancer';

const SYSTEMS = ['ubuntu', 'debian'];

const DEDICATED = ['vdc', 'voc'];

const TAGS = ['serveros'];

export class VultrProvider extends Provider implements ManagesLoadBalancers, ManagesServers {
    override readonly contracts: readonly ProviderContract[] = ['ManagesLoadBalancers', 'ManagesServers'];

    key(): string {
        return 'vultr';
    }

    name(): string {
        return 'Vultr';
    }

    fields(): ConnectField[] {
        return [
            new ConnectField({
                key: 'api_key',
                label: Provider.t('API key'),
                help: Provider.t('In the Vultr customer portal, open Account › API, enable the API and copy the key. If Access control limits where it works from, allow this panel’s address.'),
                link: 'https://my.vultr.com/settings/#settingsapi',
                linkLabel: Provider.t('Open Vultr'),
                placeholder: Provider.t('Paste the key'),
                rules: ['required', 'string', 'min:20', 'max:100', 'regex:/^\\S+$/'],
            }),
        ];
    }

    capabilities(): Capability[] {
        return [Capability.Servers, Capability.CreateServers, Capability.Resize, Capability.Power, Capability.Snapshots, Capability.DeleteServers, Capability.LoadBalancers];
    }

    override describe(capability: Capability): string {
        if (capability === Capability.Resize) return Provider.t('Upgrades a linked machine to a bigger plan, in place. Vultr can’t move one to a smaller plan.');
        if (capability === Capability.Snapshots) {
            return Provider.t('Takes snapshots of a linked machine, and lists and deletes the account’s snapshots. Vultr keeps them for the whole account.');
        }
        return super.describe(capability);
    }

    async verify(credentials: Record<string, string>): Promise<ConnectedAccount> {
        const client = new VultrClient(credentials.api_key ?? '');
        const account = row((await client.get('account')).account ?? []);
        const instances = await client.get('instances', { per_page: 1 });
        const name = typeof account.name === 'string' && trim(account.name) !== '' ? trim(account.name) : null;

        return new ConnectedAccount(name ?? 'Vultr', {
            account: name,
            email: typeof account.email === 'string' && account.email !== '' ? account.email : null,
            servers: intval(dig(instances, 'meta', 'total') ?? values(instances.instances).length),
        });
    }

    override async summary(integration: Integration): Promise<string> {
        const count = intval(integration.meta?.servers ?? 0);
        return count === 1 ? Provider.t('1 server') : Provider.t(':count servers', { count });
    }

    override async facts(integration: Integration): Promise<{ label: string; value: string }[]> {
        const meta = integration.meta ?? {};

        return [
            typeof meta.account === 'string' ? { label: Provider.t('Vultr account'), value: meta.account } : null,
            typeof meta.email === 'string' ? { label: Provider.t('Email'), value: meta.email } : null,
            { label: Provider.t('Servers'), value: String(intval(meta.servers ?? 0)) },
        ].filter((fact): fact is { label: string; value: string } => fact !== null);
    }

    async servers(integration: Integration): Promise<Server[]> {
        const regions = await this.regions(integration);

        return (await this.client(integration).all('instances', 'instances')).map((instance) => this.toServer(instance, regions));
    }

    async server(integration: Integration, id: string): Promise<Server | null> {
        let body: Row;
        try {
            body = await this.client(integration).get('instances/' + rawurlencode(id));
        } catch (e) {
            if (e instanceof IntegrationFailed && e.reason === IntegrationFailed.NOT_FOUND) return null;
            throw e;
        }

        return isArrayValue(body.instance) ? this.toServer(body.instance, await this.regions(integration)) : null;
    }

    async plans(integration: Integration): Promise<ServerPlans> {
        return ServerPlans.fromArray(
            await Cache.remember<Row>(`integrations:${integration.id}:plans`, now().addMinutes(10), async () => {
                const client = this.client(integration);
                const locations = [...(await this.regions(integration)).values()];

                const types: ServerType[] = [];
                for (const plan of await client.all('plans', 'plans', { type: 'all' })) {
                    const made = this.toType(plan);
                    if (made !== null) types.push(made);
                }
                types.sort((a, b) => spaceship([a.cpu !== 'shared', a.cores, a.memoryGb, a.diskGb, a.name], [b.cpu !== 'shared', b.cores, b.memoryGb, b.diskGb, b.name]));

                const images: Row[] = [];
                for (const os of await client.all('os', 'os')) {
                    if (SYSTEMS.includes(strval(os.family ?? '').toLowerCase()) && (os.arch ?? null) === 'x64' && isset(os.id)) images.push(os);
                }

                const keys = (await client.all('ssh-keys', 'ssh_keys')).map((k) => new SshKey(strval(k.id ?? ''), strval(k.name ?? '')));

                return new ServerPlans(locations, types, this.toImages(images), keys, 'USD').toArray();
            }),
        );
    }

    async create(integration: Integration, server: NewServer, userData: string): Promise<StartedServer> {
        const body = await this.client(integration).post('instances', {
            region: server.location,
            plan: server.type,
            os_id: ctypeDigitOrString(server.image),
            label: server.name,
            hostname: server.name,
            sshkey_id: server.keys,
            user_data: Buffer.from(userData, 'utf8').toString('base64'),
            enable_ipv6: true,
            backups: 'disabled',
            activation_email: false,
            tags: TAGS,
        });

        if (!isArrayValue(body.instance)) {
            throw new IntegrationFailed(Provider.t('Vultr didn’t say which server it made. Check the Vultr customer portal before trying again.'));
        }

        return new StartedServer(this.toServer(body.instance, await this.regions(integration)), null);
    }

    // Vultr lists the plans an instance can move to, and they only go up.
    async resizeTypes(integration: Integration, server: Server): Promise<ServerType[]> {
        const upgrades = await this.client(integration).get('instances/' + rawurlencode(server.id) + '/upgrades', { type: 'plans' });
        const allowed = values(dig(upgrades, 'upgrades', 'plans')).map(strval);

        return (await this.plans(integration)).types.filter((type) => type.name !== server.type && allowed.includes(type.name) && type.locations.includes(server.location));
    }

    async resize(integration: Integration, id: string, type: string, _growDisk: boolean): Promise<string | null> {
        await this.client(integration).patch('instances/' + rawurlencode(id), { plan: type });

        return null;
    }

    rules(): ServerRules {
        return new ServerRules({
            resizeNeedsPowerOff: false,
            resizeDisk: ServerRules.DISK_ALWAYS,
            resizeDown: false,
            gracefulRestart: false,
            snapshotsPerServer: false,
        });
    }

    async shutdown(integration: Integration, id: string): Promise<string | null> {
        return this.powerOff(integration, id);
    }

    async powerOff(integration: Integration, id: string): Promise<string | null> {
        await this.client(integration).post('instances/' + rawurlencode(id) + '/halt');

        return null;
    }

    async powerOn(integration: Integration, id: string): Promise<string | null> {
        await this.client(integration).post('instances/' + rawurlencode(id) + '/start');

        return null;
    }

    async reboot(integration: Integration, id: string): Promise<string | null> {
        await this.client(integration).post('instances/' + rawurlencode(id) + '/reboot');

        return null;
    }

    async powerCycle(integration: Integration, id: string): Promise<string | null> {
        await this.powerOff(integration, id);

        return this.powerOn(integration, id);
    }

    async action(_integration: Integration, _actionId: string): Promise<ActionState> {
        return new ActionState(ActionState.DONE);
    }

    async snapshots(integration: Integration, _serverId: string): Promise<Snapshot[]> {
        const snapshots = (await this.client(integration).all('snapshots', 'snapshots')).map((s) => this.toSnapshot(s));
        snapshots.sort((a, b) => strcmp(b.createdAt ?? '', a.createdAt ?? ''));

        return snapshots;
    }

    async snapshot(integration: Integration, serverId: string, name: string): Promise<Snapshot> {
        const body = await this.client(integration).post('snapshots', { instance_id: serverId, description: name });

        return this.toSnapshot(row(body.snapshot ?? []));
    }

    async deleteSnapshot(integration: Integration, snapshotId: string): Promise<void> {
        await this.client(integration).delete('snapshots/' + rawurlencode(snapshotId));
    }

    async delete(integration: Integration, id: string): Promise<void> {
        await this.client(integration).delete('instances/' + rawurlencode(id));
    }

    private client(integration: Integration): VultrClient {
        return new VultrClient(integration.credential('api_key'));
    }

    /** Vultr's regions by id. They're the same for every account, and an instance only names its region's id. */
    private async regions(integration: Integration): Promise<Map<string, ServerLocation>> {
        const list = await Cache.remember<Row[]>(`integrations:${integration.id}:regions`, now().addDay(), async () =>
            (await this.client(integration).all('regions', 'regions')).map((r) =>
                new ServerLocation(strval(r.id ?? ''), strval(r.city ?? r.id ?? ''), strval(r.country ?? ''), isset(r.continent) ? strval(r.continent) : null).toArray(),
            ),
        );

        const regions = new Map<string, ServerLocation>();
        for (const item of list) {
            regions.set(strval(item.name), new ServerLocation(strval(item.name), strval(item.city), strval(item.country), isset(item.zone) ? strval(item.zone) : null));
        }

        return regions;
    }

    private toServer(i: Row, regions: Map<string, ServerLocation>): Server {
        const region = regions.get(strval(i.region ?? '')) ?? null;
        const ipv4 = typeof i.main_ip === 'string' && !['', '0.0.0.0'].includes(i.main_ip) ? i.main_ip : null;
        let ipv6: string | null = null;
        if (typeof i.v6_network === 'string' && i.v6_network !== '') ipv6 = i.v6_network + '/' + intval(i.v6_network_size ?? 64);
        else if (typeof i.v6_main_ip === 'string' && i.v6_main_ip !== '') ipv6 = i.v6_main_ip + '/64';

        return new Server(
            strval(i.id ?? ''),
            strval((i.label ?? '') !== '' ? i.label : (i.hostname ?? '')),
            VultrProvider.status(i),
            strval(i.plan ?? ''),
            strval(i.plan ?? ''),
            intval(i.vcpu_count ?? 0),
            phpRound(floatval(i.ram ?? 0) / 1024, 2),
            intval(i.disk ?? 0),
            strval(i.region ?? ''),
            region?.city ?? null,
            region === null || region.country === '' ? null : region.country,
            ipv4,
            ipv6,
            'x86',
            isset(i.date_created) ? strval(i.date_created) : null,
        );
    }

    private static status(i: Row): string {
        const status = i.status ?? null;
        if (status === 'pending') return 'starting';
        if (status === 'resizing' || status === 'suspended') return 'other';
        if ((i.power_status ?? null) === 'stopped') return 'off';
        if ((i.server_status ?? null) === 'locked') return 'other';
        if ((i.server_status ?? null) === 'installingbooting') return 'starting';
        if ((i.power_status ?? null) === 'running') return 'running';
        return 'other';
    }

    private toType(plan: Row): ServerType | null {
        const id = strval(plan.id ?? '');
        const token = firstToken(id, '-');
        const kind = strval(plan.type ?? token);
        const locations = values(plan.locations ?? []).map(strval);
        if (id === '' || locations.length === 0 || kind === 'vcg' || id.startsWith('vcg') || isset(plan.gpu_vram_gb)) return null;
        const price = { monthly: floatval(plan.monthly_cost ?? 0), hourly: floatval(plan.hourly_cost ?? 0) };

        return new ServerType(
            id,
            id,
            intval(plan.vcpu_count ?? 0),
            phpRound(floatval(plan.ram ?? 0) / 1024, 2),
            intval(plan.disk ?? 0),
            DEDICATED.includes(kind) || (token !== false && DEDICATED.includes(token)) ? 'dedicated' : 'shared',
            'x86',
            'local',
            locations,
            fillKeys(locations, price),
        );
    }

    /** Ubuntu first, newest first, with the newest Ubuntu LTS picked. */
    private toImages(images: Row[]): ServerImage[] {
        const os = (image: Row): string => strval(image.family ?? '').toLowerCase();
        const version = (image: Row): string => /(\d+(?:\.\d+)?)/.exec(strval(image.name ?? ''))?.[1] ?? '0';
        images.sort((a, b) => compareSearch(searchIndex(os(a), SYSTEMS), searchIndex(os(b), SYSTEMS)) || versionCompare(version(b), version(a)));

        let lts: string | null = null;
        for (const image of images) {
            if (lts === null && os(image) === 'ubuntu' && strval(image.name ?? '').includes('LTS')) lts = strval(image.id);
        }

        return images.map(
            (image) => new ServerImage(strval(image.id), strval(image.name ?? ''), os(image), version(image) === '0' ? null : version(image), 'x86', strval(image.id) === lts),
        );
    }

    private toSnapshot(s: Row): Snapshot {
        const gb = (bytes: unknown): number | null => (isNumeric(bytes) && floatval(bytes) > 0 ? phpRound(floatval(bytes) / 1024 ** 3, 2) : null);
        const disk = gb(s.size ?? null);
        const status = s.status ?? null;

        return new Snapshot(
            strval(s.id ?? ''),
            strval(s.description ?? ''),
            status === 'complete' ? 'available' : status === 'pending' ? 'creating' : strval(s.status ?? 'creating'),
            gb(s.compressed_size ?? null),
            disk === null ? null : Math.ceil(disk),
            isset(s.date_created) ? strval(s.date_created) : null,
        );
    }

    async loadBalancerRegions(integration: Integration): Promise<{ id: string; name: string }[]> {
        const regions = await this.client(integration).all('regions', 'regions');

        return regions
            .filter((r) => typeof r.id === 'string')
            .map((r) => ({ id: String(r.id), name: (strval(r.city ?? r.id) + ' (' + String(r.id) + ')').trim() }));
    }

    async createLoadBalancer(integration: Integration, spec: LoadBalancerSpec): Promise<ProvisionedLoadBalancer> {
        const instances = this.instanceIds(spec.targets);
        if (instances.length === 0) {
            throw new IntegrationFailed(Provider.t('Vultr Load Balancers attach to instances linked to this Vultr account. Link the serving machines first.'));
        }
        const body = await this.client(integration).post('load-balancers', this.vultrLoadBalancerPayload(spec, instances));
        const lb = isArrayValue(body.load_balancer) ? body.load_balancer : {};
        if (typeof lb.id !== 'string' || lb.id === '') throw new IntegrationFailed(Provider.t('Vultr didn’t say which load balancer it made.'));

        return new ProvisionedLoadBalancer(lb.id, spec.region, typeof lb.ipv4 === 'string' && lb.ipv4 !== '' ? lb.ipv4 : null);
    }

    async syncLoadBalancer(
        integration: Integration,
        externalId: string,
        spec: LoadBalancerSpec,
        _poolId: string | null = null,
        _monitorId: string | null = null,
        _meta: Record<string, unknown> = {},
    ): Promise<ProvisionedLoadBalancer> {
        const instances = this.instanceIds(spec.targets);
        if (instances.length === 0) {
            throw new IntegrationFailed(Provider.t('Vultr Load Balancers attach to instances linked to this Vultr account. Link the serving machines first.'));
        }
        const client = this.client(integration);
        let body: Row;
        try {
            await client.patch('load-balancers/' + rawurlencode(externalId), this.vultrLoadBalancerPayload(spec, instances));
            body = await client.get('load-balancers/' + rawurlencode(externalId));
        } catch (e) {
            if (e instanceof IntegrationFailed && e.reason === IntegrationFailed.NOT_FOUND) return this.createLoadBalancer(integration, spec);
            throw e;
        }
        const lb = isArrayValue(body.load_balancer) ? body.load_balancer : {};

        return new ProvisionedLoadBalancer(externalId, spec.region, typeof lb.ipv4 === 'string' && lb.ipv4 !== '' ? lb.ipv4 : null);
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
            await this.client(integration).delete('load-balancers/' + rawurlencode(externalId));
        } catch (e) {
            if (!(e instanceof IntegrationFailed) || e.reason !== IntegrationFailed.NOT_FOUND) throw e;
        }
    }

    private instanceIds(targets: LoadBalancerTarget[]): string[] {
        const ids: string[] = [];
        for (const target of targets) {
            if (typeof target.providerServerId === 'string' && target.providerServerId !== '') ids.push(target.providerServerId);
        }

        return [...new Set(ids)];
    }

    private vultrLoadBalancerPayload(spec: LoadBalancerSpec, instances: string[]): Row {
        const proto = spec.protocol === 'tcp' ? 'tcp' : 'http';

        return {
            region: spec.region,
            label: spec.name,
            balancing_algorithm: 'roundrobin',
            health_check: {
                protocol: proto,
                port: spec.healthPort,
                path: proto === 'http' ? spec.healthPath : '',
                check_interval: 15,
                response_timeout: 5,
                unhealthy_threshold: 3,
                healthy_threshold: 2,
            },
            forwarding_rules: [
                {
                    frontend_protocol: proto,
                    frontend_port: spec.listenPort,
                    backend_protocol: proto,
                    backend_port: spec.targetPort,
                },
            ],
            instances,
        };
    }
}
