/**
 * App\Support\Integrations\OVHcloud\OVHcloudProvider: one OVHcloud Public Cloud project.
 * Its instances are made, resized, restarted and snapshotted; the account's dedicated
 * servers are listed and linked to machines by address, but only read (they're another
 * API). OVHcloud has no action objects for instances, so changes are followed by
 * watching the instance, and flavors and images have an id per region, so ServerOS
 * names them by their name and looks the id up in the region.
 *
 *   await new OVHcloudProvider().servers(integration);
 */
import { createHash } from 'node:crypto';
import { Cache } from '@/server/laravel/cache';
import { now } from '@/server/laravel/clock';
import { filterIp } from '@/server/laravel/ip';
import { boolval, floatval, intval, strval, trim } from '@/server/laravel/php';
import { transChoice } from '@/server/laravel/translator';
import type { Integration } from '@/server/models/Integration';
import type { Machine } from '@/server/models/Machine';
import { Capability } from '../Capability';
import { dig, isArrayValue, isNumeric, isset, phpRound, rawurlencode, row, type Row, spaceship, strcmp, values, versionCompare } from '../cloud';
import { ConnectedAccount } from '../ConnectedAccount';
import { ConnectField } from '../ConnectField';
import { IntegrationFailed } from '../IntegrationFailed';
import { Provider, type ProviderContract } from '../Provider';
import { ActionState } from '../Servers/ActionState';
import { CloudInit } from '../Servers/CloudInit';
import type { LimitsServers } from '../Servers/LimitsServers';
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
import { OVHcloudClient } from './OVHcloudClient';

interface Flavor {
    id: string;
    name: string;
    region: string;
    vcpus: number;
    ram: number;
    disk: number;
    type: string;
    available: boolean;
    resize: boolean;
    linux: boolean;
    hourly: string | null;
    monthly: string | null;
}

interface RegionRow {
    name: string;
    city: string;
    country: string;
    zone: string | null;
    up: boolean;
}

interface Project {
    id: string;
    name: string;
    status: string;
}

interface Catalogue {
    currency: string | null;
    prices: Record<string, { hourly?: number; monthly?: number }>;
}

interface Hardware {
    label: string | null;
    cores: number;
    memoryGb: number;
    diskGb: number;
    architecture: string;
    ipv6: string | null;
}

const SUBSIDIARIES: Record<string, string> = { 'ovh-eu': 'FR', 'ovh-ca': 'CA', 'ovh-us': 'US' };

const CURRENCIES: Record<string, string> = { 'ovh-eu': 'EUR', 'ovh-ca': 'CAD', 'ovh-us': 'USD' };

const MAX_PROJECTS = 25;

const MAX_DEDICATED = 50;

const HOURS_A_MONTH = 730;

const SYSTEM = /^(Ubuntu|Debian) (\d+(?:\.\d+)?)$/;

const GPU = /^(t1|t2|a10|a100|h100|h200|l4|l40s|rtx\d*)-/;

const PLACES: Record<string, string> = {
    GRA: 'Gravelines',
    RBX: 'Roubaix',
    SBG: 'Strasbourg',
    PAR: 'Paris',
    MRS: 'Marseille',
    BHS: 'Beauharnois',
    TOR: 'Toronto',
    DE: 'Frankfurt',
    FRA: 'Frankfurt',
    LIM: 'Limburg',
    UK: 'London',
    ERI: 'London',
    LON: 'London',
    WAW: 'Warsaw',
    MIL: 'Milan',
    MAD: 'Madrid',
    BRU: 'Brussels',
    AMS: 'Amsterdam',
    ZRH: 'Zurich',
    VIE: 'Vienna',
    PRG: 'Prague',
    LIS: 'Lisbon',
    DUB: 'Dublin',
    CPH: 'Copenhagen',
    HEL: 'Helsinki',
    STO: 'Stockholm',
    OSL: 'Oslo',
    MAN: 'Manchester',
    SGP: 'Singapore',
    SYD: 'Sydney',
    YNM: 'Mumbai',
    MUM: 'Mumbai',
    VIN: 'Vint Hill',
    HIL: 'Hillsboro',
    'US-EAST-VA': 'Vint Hill',
    'US-WEST-OR': 'Hillsboro',
    NYC: 'New York',
    ATL: 'Atlanta',
    LAX: 'Los Angeles',
    CHI: 'Chicago',
    DAL: 'Dallas',
    MIA: 'Miami',
};

const COUNTRIES: Record<string, string> = {
    gra: 'FR',
    rbx: 'FR',
    sbg: 'FR',
    par: 'FR',
    bhs: 'CA',
    tor: 'CA',
    lim: 'DE',
    fra: 'DE',
    eri: 'GB',
    lon: 'GB',
    waw: 'PL',
    sgp: 'SG',
    syd: 'AU',
    ynm: 'IN',
    vin: 'US',
    hil: 'US',
};

export class OVHcloudProvider extends Provider implements LimitsServers, ManagesServers {
    /** The rights the keys need, and nothing more. */
    static readonly RIGHTS: Record<string, string[]> = {
        GET: ['/me', '/cloud/project', '/cloud/project/*', '/dedicated/server', '/dedicated/server/*'],
        POST: ['/cloud/project/*'],
        DELETE: ['/cloud/project/*'],
    };

    static readonly DEDICATED = 'dedicated:';

    override readonly contracts: readonly ProviderContract[] = ['LimitsServers', 'ManagesServers'];

    key(): string {
        return 'ovhcloud';
    }

    name(): string {
        return 'OVHcloud';
    }

    fields(): ConnectField[] {
        const key = (name: string, label: string, placeholder: string) =>
            new ConnectField({ key: name, label, placeholder, rules: ['required', 'string', 'min:8', 'max:64', 'regex:/^[A-Za-z0-9]+$/'] });

        return [
            new ConnectField({
                key: 'endpoint',
                label: Provider.t('OVHcloud account'),
                secret: false,
                help: Provider.t('Make keys opens OVHcloud’s token page with the rights ServerOS needs filled in. Sign in, set Validity to Unlimited and create the keys.'),
                link: OVHcloudProvider.tokenLink('ovh-eu'),
                linkLabel: Provider.t('Make keys'),
                rules: ['required', 'string', 'in:' + Object.keys(OVHcloudClient.ENDPOINTS).join(',')],
                value: 'ovh-eu',
                options: [
                    { value: 'ovh-eu', label: Provider.t('Europe'), link: OVHcloudProvider.tokenLink('ovh-eu') },
                    { value: 'ovh-ca', label: Provider.t('Canada and Asia-Pacific'), link: OVHcloudProvider.tokenLink('ovh-ca') },
                    { value: 'ovh-us', label: Provider.t('United States'), link: OVHcloudProvider.tokenLink('ovh-us') },
                ],
            }),
            key('application_key', Provider.t('Application key'), Provider.t('Paste the application key')),
            key('application_secret', Provider.t('Application secret'), Provider.t('Paste the application secret')),
            key('consumer_key', Provider.t('Consumer key'), Provider.t('Paste the consumer key')),
            new ConnectField({
                key: 'project',
                label: Provider.t('Public Cloud project ID'),
                secret: false,
                help: Provider.t('Leave it empty when the account has one Public Cloud project. With several, copy the ID shown under the project’s name in the Control Panel.'),
                placeholder: Provider.t('Optional'),
                rules: ['nullable', 'string', 'max:64', 'regex:/^[A-Za-z0-9-]+$/'],
            }),
        ];
    }

    static tokenLink(endpoint: string): string {
        const rights: string[] = [];
        for (const [method, paths] of Object.entries(OVHcloudProvider.RIGHTS)) {
            for (const path of paths) rights.push(method + '=' + path);
        }
        const url = OVHcloudClient.url(endpoint);

        return url.slice(0, url.length - '/1.0'.length) + '/createToken/?' + rights.join('&');
    }

    capabilities(): Capability[] {
        return [Capability.Servers, Capability.CreateServers, Capability.Resize, Capability.Power, Capability.Snapshots, Capability.DeleteServers];
    }

    capabilitiesOf(server: Server): Capability[] {
        return server.id.startsWith(OVHcloudProvider.DEDICATED) ? [Capability.Servers] : this.capabilities();
    }

    override describe(capability: Capability): string {
        switch (capability) {
            case Capability.Servers:
                return Provider.t(
                    'Matches the project’s instances, and the account’s dedicated servers, to your machines by IP address, and lists the ones that aren’t in ServerOS yet. Dedicated servers are only listed.',
                );
            case Capability.Resize:
                return Provider.t('Moves a linked instance to another model with a disk at least as big, and restarts it. A flex model moves to any other flex model.');
            case Capability.Power:
                return Provider.t('Restarts a linked instance gently, or hard reboots it, even when its daemon is offline.');
            default:
                return super.describe(capability);
        }
    }

    async verify(credentials: Record<string, string>): Promise<ConnectedAccount> {
        const client = OVHcloudProvider.clientFor(credentials);
        const me = await client.get('me');
        const projects = await this.projects(client);
        const wanted = trim(credentials.project ?? '');

        let project: Project;
        if (wanted !== '') {
            const found = projects.find((p) => p.id === wanted);
            if (found === undefined || ['deleted', 'deleting'].includes(found.status)) {
                throw IntegrationFailed.hint(
                    Provider.t('These keys can’t see a Public Cloud project with that ID. Check it, or leave it empty when the account has one project.'),
                    IntegrationFailed.NOT_FOUND,
                    null,
                    'project',
                );
            }
            project = found;
        } else {
            const usable = projects.filter((p) => ['ok', 'creating', 'suspended'].includes(p.status));
            if (usable.length === 0) {
                throw IntegrationFailed.hint(
                    Provider.t('This OVHcloud account has no Public Cloud project yet. Make one in the Control Panel, then connect again.'),
                    IntegrationFailed.NOT_FOUND,
                    null,
                    'project',
                );
            }
            if (usable.length > 1) {
                throw new IntegrationFailed(
                    Provider.t('This account has :count Public Cloud projects: :projects. Paste the ID of the one to connect.', {
                        count: usable.length,
                        projects: usable.map((p) => (p.name === '' ? p.id : p.name) + ' (' + p.id + ')').join(', '),
                    }),
                    IntegrationFailed.INVALID,
                    null,
                    'project',
                    Provider.t('This account has more than one Public Cloud project. Paste the ID of the one to connect.'),
                );
            }
            project = usable[0];
        }
        if (project.status === 'suspended') {
            throw new IntegrationFailed(
                Provider.t('OVHcloud has suspended this Public Cloud project. Sort it out in the Control Panel, then connect again.'),
                IntegrationFailed.PERMISSION,
                null,
                'project',
            );
        }

        const instances = (await client.list('cloud/project/' + rawurlencode(project.id) + '/instance')).length;
        const dedicated = (await this.dedicatedNames(client)).length;
        const endpoint = OVHcloudProvider.endpointOf(credentials);
        const currency = isArrayValue(me.currency) ? (me.currency.code ?? null) : null;

        return new ConnectedAccount(
            project.name === '' ? 'OVHcloud' : project.name,
            {
                account: typeof me.nichandle === 'string' ? me.nichandle : null,
                project: project.id,
                projectName: project.name === '' ? null : project.name,
                endpoint,
                subsidiary: typeof me.ovhSubsidiary === 'string' ? me.ovhSubsidiary : SUBSIDIARIES[endpoint],
                currency: typeof currency === 'string' ? currency : CURRENCIES[endpoint],
                servers: instances + dedicated,
                dedicated,
            },
            wanted === '' ? { project: project.id } : {},
        );
    }

    override async summary(integration: Integration): Promise<string> {
        const count = intval(integration.meta?.servers ?? 0);
        return count === 1 ? Provider.t('1 server') : Provider.t(':count servers', { count });
    }

    override async facts(integration: Integration): Promise<{ label: string; value: string }[]> {
        const meta = integration.meta ?? {};
        const regions: Record<string, string> = { 'ovh-eu': Provider.t('Europe'), 'ovh-ca': Provider.t('Canada and Asia-Pacific'), 'ovh-us': Provider.t('United States') };
        const project = this.projectId(integration);
        const dedicated = intval(meta.dedicated ?? 0);

        return [
            { label: Provider.t('Project'), value: typeof meta.projectName === 'string' ? meta.projectName : project },
            typeof meta.account === 'string' ? { label: Provider.t('OVHcloud account'), value: meta.account } : null,
            { label: Provider.t('Region'), value: regions[OVHcloudProvider.endpointOf(integration.credentials ?? {})] },
            { label: Provider.t('Servers'), value: String(intval(meta.servers ?? 0)) },
            dedicated > 0 ? { label: Provider.t('Dedicated servers, listed only'), value: String(dedicated) } : null,
        ].filter((fact): fact is { label: string; value: string } => fact !== null);
    }

    override async usage(integration: Integration): Promise<string[]> {
        const rows = await integration.servers().where('server_id', 'like', OVHcloudProvider.DEDICATED + '%').get();
        if (rows.length === 0) return [];
        const linked: string[] = [];
        for (const row of rows) {
            const machine = await row.related<Machine>('machine');
            if (machine?.name) linked.push(machine.name);
        }
        linked.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
        const out = [
            transChoice(':count dedicated server is listed here. ServerOS only reads it.|:count dedicated servers are listed here. ServerOS only reads them.', rows.length, { count: rows.length }),
        ];
        if (linked.length > 0) {
            out.push(
                transChoice(':machines is on a dedicated server, so it has no server actions here.|:machines are on dedicated servers, so they have no server actions here.', linked.length, {
                    machines: linked.join(', '),
                }),
            );
        }

        return out;
    }

    async servers(integration: Integration): Promise<Server[]> {
        const client = this.client(integration);
        const path = this.path(integration);
        const flavors = new Map<string, Flavor>();
        for (const flavor of await this.flavors(integration)) flavors.set(flavor.id, flavor);
        const regions = await this.regions(integration);

        const servers: Server[] = [];
        for (const instance of await client.list(path + '/instance')) {
            if (!isArrayValue(instance) || !isset(instance.id)) continue;
            let flavor = isArrayValue(instance.flavor) ? OVHcloudProvider.flavorRow(instance.flavor) : (flavors.get(strval(instance.flavorId ?? '')) ?? null);
            if (flavor === null) {
                const detail = await client.get(path + '/instance/' + rawurlencode(strval(instance.id)));
                flavor = isArrayValue(detail.flavor) ? OVHcloudProvider.flavorRow(detail.flavor) : null;
            }
            servers.push(this.toServer(instance, flavor, regions));
        }

        for (const name of (await this.dedicatedNames(client)).slice(0, MAX_DEDICATED)) {
            const server = await this.dedicatedServer(integration, client, name);
            if (server !== null) servers.push(server);
        }

        return servers;
    }

    async server(integration: Integration, id: string): Promise<Server | null> {
        const client = this.client(integration);
        if (id.startsWith(OVHcloudProvider.DEDICATED)) {
            return this.dedicatedServer(integration, client, id.slice(OVHcloudProvider.DEDICATED.length));
        }

        let instance: Row;
        try {
            instance = await client.get(this.path(integration) + '/instance/' + rawurlencode(id));
        } catch (e) {
            if (e instanceof IntegrationFailed && e.reason === IntegrationFailed.NOT_FOUND) return null;
            throw e;
        }
        if (!isset(instance.id)) return null;
        let flavor = isArrayValue(instance.flavor) ? OVHcloudProvider.flavorRow(instance.flavor) : null;
        if (flavor === null) {
            for (const candidate of await this.flavors(integration)) {
                if (candidate.id === (instance.flavorId ?? null)) flavor = candidate;
            }
        }

        return this.toServer(instance, flavor, await this.regions(integration));
    }

    async plans(integration: Integration): Promise<ServerPlans> {
        return ServerPlans.fromArray(
            await Cache.remember<Row>(`integrations:${integration.id}:plans`, now().addMinutes(10), async () => {
                const client = this.client(integration);
                const path = this.path(integration);
                const regions = new Map<string, ServerLocation>();
                for (const region of await this.regionRows(integration)) {
                    if (region.up) regions.set(region.name, new ServerLocation(region.name, region.city, region.country, region.zone));
                }
                const catalogue = await this.catalogue(integration);

                const byName = new Map<string, Flavor[]>();
                for (const flavor of await this.flavors(integration)) {
                    if (flavor.available && regions.has(flavor.region) && !OVHcloudProvider.gpu(flavor)) {
                        byName.set(flavor.name, [...(byName.get(flavor.name) ?? []), flavor]);
                    }
                }
                const types: ServerType[] = [];
                for (const [name, list] of byName) {
                    const prices: Record<string, ServerPrice> = {};
                    for (const flavor of list) {
                        const price = OVHcloudProvider.priceOf(flavor, catalogue.prices);
                        if (price !== null) prices[flavor.region] = price;
                    }
                    const locations = [...new Set(list.map((flavor) => flavor.region))].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
                    types.push(
                        new ServerType(
                            name,
                            name,
                            list[0].vcpus,
                            list[0].ram,
                            list[0].disk,
                            /^(d2|s1|vps)-/.test(name) ? 'shared' : 'dedicated',
                            'x86',
                            'local',
                            locations,
                            prices,
                        ),
                    );
                }
                types.sort((a, b) =>
                    spaceship(
                        [a.cpu !== 'shared', a.name.endsWith('-flex'), a.cores, a.memoryGb, a.diskGb, a.name],
                        [b.cpu !== 'shared', b.name.endsWith('-flex'), b.cores, b.memoryGb, b.diskGb, b.name],
                    ),
                );

                const offered = new Set<string>();
                for (const type of types) for (const location of type.locations) offered.add(location);
                const locations = [...regions.values()].filter((location) => offered.has(location.name));

                const keys: SshKey[] = [];
                for (const key of await client.list(path + '/sshkey')) {
                    if (isArrayValue(key) && isset(key.id)) keys.push(new SshKey(strval(key.id), strval(key.name ?? key.id)));
                }

                const currency = integration.meta?.currency ?? catalogue.currency ?? CURRENCIES[OVHcloudProvider.endpointOf(integration.credentials ?? {})];

                return new ServerPlans(locations, types, await this.images(client, path), keys, typeof currency === 'string' ? currency : 'EUR').toArray();
            }),
        );
    }

    async create(integration: Integration, server: NewServer, userData: string): Promise<StartedServer> {
        const client = this.client(integration);
        const path = this.path(integration);
        const flavor = await this.flavorIn(client, path, server.location, server.type);
        if (flavor === null) throw new IntegrationFailed(Provider.t('OVHcloud can’t make that model in this region right now. Pick another.'));
        let image: string | null = null;
        for (const candidate of await client.list(path + '/image', { osType: 'linux', region: server.location })) {
            if (isArrayValue(candidate) && (candidate.name ?? null) === server.image && (candidate.flavorType ?? null) === null && (candidate.status ?? 'active') === 'active') {
                image = strval(candidate.id);
            }
        }
        if (image === null) throw new IntegrationFailed(Provider.t('OVHcloud doesn’t offer that system in this region. Pick another.'));

        const extra: string[] = [];
        if (server.keys.length > 1) {
            for (const key of await client.list(path + '/sshkey')) {
                if (isArrayValue(key) && server.keys.slice(1).includes(strval(key.id ?? '')) && typeof key.publicKey === 'string') extra.push(key.publicKey);
            }
        }

        const instance = await client.post(path + '/instance', {
            name: server.name,
            region: server.location,
            flavorId: flavor.id,
            imageId: image,
            monthlyBilling: false,
            userData: CloudInit.withKeys(userData, extra),
            ...(server.keys.length === 0 ? {} : { sshKeyId: server.keys[0] }),
        });
        if (!isset(instance.id)) {
            throw new IntegrationFailed(Provider.t('OVHcloud didn’t say which instance it made. Check the Control Panel before trying again.'));
        }

        return new StartedServer(this.toServer(instance, flavor, await this.regions(integration)), null);
    }

    // OVHcloud moves a classic model only to one with a disk at least as big, and a flex model only to another flex model.
    async resizeTypes(integration: Integration, server: Server): Promise<ServerType[]> {
        const flavors = (await this.client(integration).list(this.path(integration) + '/flavor', { region: server.location }))
            .map((candidate) => (isArrayValue(candidate) ? OVHcloudProvider.flavorRow(candidate) : null))
            .filter((candidate): candidate is Flavor => candidate !== null && candidate.linux);
        const current = flavors.find((flavor) => flavor.name === server.type) ?? null;
        if (current !== null && !current.resize) return [];
        const flex = server.type.endsWith('-flex');
        const allowed: string[] = [];
        for (const flavor of flavors) {
            if (
                flavor.name !== server.type &&
                flavor.available &&
                !OVHcloudProvider.gpu(flavor) &&
                (flex ? flavor.name.endsWith('-flex') : !flavor.name.endsWith('-flex') && flavor.disk >= server.diskGb)
            ) {
                allowed.push(flavor.name);
            }
        }

        return (await this.plans(integration)).types.filter((type) => allowed.includes(type.name) && type.locations.includes(server.location));
    }

    async resize(integration: Integration, id: string, type: string, _growDisk: boolean): Promise<string | null> {
        const client = this.client(integration);
        const path = this.path(integration);
        const region = strval((await client.get(path + '/instance/' + rawurlencode(id))).region ?? '');
        const flavor = await this.flavorIn(client, path, region, type);
        if (flavor === null) throw new IntegrationFailed(Provider.t('OVHcloud can’t move it to that model in this region right now. Pick another.'));
        await client.post(path + '/instance/' + rawurlencode(id) + '/resize', { flavorId: flavor.id });

        return null;
    }

    rules(): ServerRules {
        return new ServerRules({
            resizeNeedsPowerOff: false,
            resizeDisk: ServerRules.DISK_ALWAYS,
            resizeDown: true,
            gracefulRestart: true,
            snapshotsPerServer: true,
        });
    }

    async shutdown(integration: Integration, id: string): Promise<string | null> {
        return this.powerOff(integration, id);
    }

    async powerOff(integration: Integration, id: string): Promise<string | null> {
        await this.client(integration).post(this.instancePath(integration, id) + '/stop');

        return null;
    }

    async powerOn(integration: Integration, id: string): Promise<string | null> {
        await this.client(integration).post(this.instancePath(integration, id) + '/start');

        return null;
    }

    async reboot(integration: Integration, id: string): Promise<string | null> {
        await this.client(integration).post(this.instancePath(integration, id) + '/reboot', { type: 'soft' });

        return null;
    }

    async powerCycle(integration: Integration, id: string): Promise<string | null> {
        await this.client(integration).post(this.instancePath(integration, id) + '/reboot', { type: 'hard' });

        return null;
    }

    async action(_integration: Integration, _actionId: string): Promise<ActionState> {
        return new ActionState(ActionState.DONE);
    }

    async snapshots(integration: Integration, serverId: string): Promise<Snapshot[]> {
        const snapshots: Snapshot[] = [];
        for (const image of await this.client(integration).list(this.path(integration) + '/snapshot', { instanceId: serverId })) {
            if (isArrayValue(image) && isset(image.id)) snapshots.push(this.toSnapshot(image));
        }
        snapshots.sort((a, b) => strcmp(b.createdAt ?? '', a.createdAt ?? ''));

        return snapshots;
    }

    async snapshot(integration: Integration, serverId: string, name: string): Promise<Snapshot> {
        const body = await this.client(integration).post(this.instancePath(integration, serverId) + '/snapshot', { snapshotName: name });
        if (typeof body.snapshotId === 'string' && body.snapshotId !== '') {
            return new Snapshot(body.snapshotId, name, 'creating', null, null, now().toIso8601String());
        }

        return (await this.snapshots(integration, serverId)).find((s) => s.name === name) ?? new Snapshot('', name, 'creating', null, null, now().toIso8601String());
    }

    async deleteSnapshot(integration: Integration, snapshotId: string): Promise<void> {
        await this.client(integration).delete(this.path(integration) + '/snapshot/' + rawurlencode(snapshotId));
    }

    async delete(integration: Integration, id: string): Promise<void> {
        await this.client(integration).delete(this.instancePath(integration, id));
    }

    private static clientFor(credentials: Record<string, string>): OVHcloudClient {
        return new OVHcloudClient(
            OVHcloudProvider.endpointOf(credentials),
            credentials.application_key ?? '',
            credentials.application_secret ?? '',
            credentials.consumer_key ?? '',
        );
    }

    private static endpointOf(credentials: Record<string, string>): string {
        const endpoint = credentials.endpoint ?? '';

        return OVHcloudClient.ENDPOINTS[endpoint] !== undefined ? endpoint : 'ovh-eu';
    }

    private client(integration: Integration): OVHcloudClient {
        return OVHcloudProvider.clientFor(integration.credentials ?? {});
    }

    private projectId(integration: Integration): string {
        const id = integration.credential('project');

        return id !== '' ? id : strval(integration.meta?.project ?? '');
    }

    private path(integration: Integration): string {
        return 'cloud/project/' + rawurlencode(this.projectId(integration));
    }

    private instancePath(integration: Integration, id: string): string {
        return this.path(integration) + '/instance/' + rawurlencode(id);
    }

    private async projects(client: OVHcloudClient): Promise<Project[]> {
        const projects: Project[] = [];
        const ids = (await client.list('cloud/project')).filter((id): id is string => typeof id === 'string').slice(0, MAX_PROJECTS);
        for (const id of ids) {
            const project = await client.get('cloud/project/' + rawurlencode(id));
            const name = project.description ?? project.projectName ?? '';
            projects.push({
                id: strval(project.project_id ?? id),
                name: typeof name === 'string' ? trim(name) : '',
                status: strval(project.status ?? 'ok'),
            });
        }

        return projects;
    }

    /** The project's Linux flavors in every region, kept for ten minutes. */
    private async flavors(integration: Integration): Promise<Flavor[]> {
        return Cache.remember<Flavor[]>(`integrations:${integration.id}:ovh-flavors`, now().addMinutes(10), async () =>
            (await this.client(integration).list(this.path(integration) + '/flavor'))
                .map((candidate) => (isArrayValue(candidate) ? OVHcloudProvider.flavorRow(candidate) : null))
                .filter((flavor): flavor is Flavor => flavor !== null && flavor.linux),
        );
    }

    private static flavorRow(flavor: Row): Flavor {
        let resize = true;
        for (const capability of values(flavor.capabilities ?? [])) {
            if (isArrayValue(capability) && (capability.name ?? null) === 'resize') resize = boolval(capability.enabled ?? false);
        }
        const name = strval(flavor.name ?? '');
        const codes = row(flavor.planCodes ?? []);

        return {
            id: strval(flavor.id ?? ''),
            name,
            region: strval(flavor.region ?? ''),
            vcpus: intval(flavor.vcpus ?? 0),
            ram: floatval(flavor.ram ?? 0),
            disk: intval(flavor.disk ?? 0),
            type: strval(flavor.type ?? ''),
            available: boolval(flavor.available ?? true),
            resize,
            linux: (flavor.osType ?? 'linux') === 'linux' && !name.startsWith('win-'),
            hourly: typeof codes.hourly === 'string' ? codes.hourly : null,
            monthly: typeof codes.monthly === 'string' ? codes.monthly : null,
        };
    }

    private static gpu(flavor: { name: string; type: string }): boolean {
        return flavor.type.toLowerCase().includes('gpu') || GPU.test(flavor.name);
    }

    private async flavorIn(client: OVHcloudClient, path: string, region: string, name: string): Promise<Flavor | null> {
        for (const candidate of await client.list(path + '/flavor', { region })) {
            if (isArrayValue(candidate) && (candidate.name ?? null) === name && (candidate.region ?? region) === region) {
                const flavor = OVHcloudProvider.flavorRow(candidate);
                if (flavor.linux) return flavor;
            }
        }

        return null;
    }

    /** The project's regions, with where they are and whether instances can be made there now. They change rarely, so they're kept for a day. */
    private async regionRows(integration: Integration): Promise<RegionRow[]> {
        return Cache.remember<RegionRow[]>(`integrations:${integration.id}:ovh-regions`, now().addDay(), async () => {
            const client = this.client(integration);
            const rows: RegionRow[] = [];
            for (const name of (await client.list(this.path(integration) + '/region')).filter((n): n is string => typeof n === 'string')) {
                const region = await client.get(this.path(integration) + '/region/' + rawurlencode(name));
                let instances: boolean | null = null;
                for (const service of values(region.services ?? [])) {
                    if (isArrayValue(service) && (service.name ?? null) === 'instance') instances = (service.status ?? null) === 'UP';
                }
                rows.push({
                    name,
                    city: OVHcloudProvider.city(strval(region.datacenterLocation ?? ''), name),
                    country: strval(region.countryCode ?? '').toUpperCase(),
                    zone: isset(region.continentCode) ? strval(region.continentCode) : null,
                    up: (region.status ?? 'UP') === 'UP' && instances !== false,
                });
            }

            return rows;
        });
    }

    private async regions(integration: Integration): Promise<Map<string, ServerLocation>> {
        const regions = new Map<string, ServerLocation>();
        for (const region of await this.regionRows(integration)) {
            regions.set(region.name, new ServerLocation(region.name, region.city, region.country, region.zone));
        }

        return regions;
    }

    private static city(location: string, region: string): string {
        location = location.toUpperCase();
        const parts = location.split('-');
        const letters = /^[A-Z]+/.exec(region.toUpperCase())?.[0] ?? '';

        return PLACES[location] ?? PLACES[parts[parts.length - 1]] ?? PLACES[letters] ?? (location !== '' ? location : region);
    }

    /** Prices by plan code from OVHcloud's public catalogue (no keys needed), kept for a day. When the catalogue can't be read, types have no price. */
    private async catalogue(integration: Integration): Promise<Catalogue> {
        const endpoint = OVHcloudProvider.endpointOf(integration.credentials ?? {});
        const subsidiary = typeof integration.meta?.subsidiary === 'string' ? integration.meta.subsidiary : SUBSIDIARIES[endpoint];

        try {
            return await Cache.remember<Catalogue>(`integrations:ovhcloud:catalogue:${endpoint}:${subsidiary}`, now().addDay(), async () => {
                const catalogue = await this.client(integration).anonymous().get('order/catalog/public/cloud', { ovhSubsidiary: subsidiary });
                const prices: Catalogue['prices'] = {};
                for (const plan of [...values(catalogue.addons ?? []), ...values(catalogue.plans ?? [])]) {
                    if (!isArrayValue(plan) || typeof plan.planCode !== 'string') continue;
                    const code = plan.planCode;
                    for (const pricing of values(plan.pricings ?? [])) {
                        if (!isArrayValue(pricing) || !isNumeric(pricing.price ?? null)) continue;
                        const unit = strval(pricing.intervalUnit ?? '');
                        let kind: 'hourly' | 'monthly' | null = null;
                        if (unit === 'hour') kind = 'hourly';
                        else if (unit === 'month') kind = 'monthly';
                        else if (code.includes('consumption')) kind = 'hourly';
                        else if (code.includes('monthly')) kind = 'monthly';
                        if (kind !== null && prices[code]?.[kind] === undefined) {
                            prices[code] ??= {};
                            prices[code][kind] = floatval(pricing.price) / 100_000_000;
                        }
                    }
                }
                const currency = dig(catalogue, 'locale', 'currencyCode');

                return { currency: typeof currency === 'string' ? currency : null, prices };
            });
        } catch (e) {
            if (e instanceof IntegrationFailed) return { currency: null, prices: {} };
            throw e;
        }
    }

    /** What an instance made by ServerOS costs: it's billed by the hour, so a month is 730 hours of it. */
    private static priceOf(flavor: Flavor, prices: Catalogue['prices']): ServerPrice | null {
        const hourly = flavor.hourly === null ? null : (prices[flavor.hourly]?.hourly ?? null);
        if (hourly !== null) return { monthly: phpRound(hourly * HOURS_A_MONTH, 2), hourly };
        const monthly = flavor.monthly === null ? null : (prices[flavor.monthly]?.monthly ?? null);

        return monthly === null ? null : { monthly, hourly: phpRound(monthly / HOURS_A_MONTH, 4) };
    }

    /** Ubuntu and Debian, newest first, with the newest Ubuntu LTS picked. Images have an id per region, so they're named by their name. */
    private async images(client: OVHcloudClient, path: string): Promise<ServerImage[]> {
        const byName = new Map<string, { name: string; os: string; version: string }>();
        for (const image of await client.list(path + '/image', { osType: 'linux' })) {
            if (!isArrayValue(image) || (image.flavorType ?? null) !== null || (image.status ?? 'active') !== 'active' || (image.visibility ?? 'public') !== 'public') continue;
            const m = SYSTEM.exec(strval(image.name ?? ''));
            if (m !== null) byName.set(m[0], { name: m[0], os: m[1].toLowerCase(), version: m[2] });
        }
        const found = [...byName.values()];
        found.sort((a, b) => spaceship([a.os !== 'ubuntu'], [b.os !== 'ubuntu']) || versionCompare(b.version, a.version));

        let lts: string | null = null;
        for (const image of found) {
            const m = /^(\d+)\.04$/.exec(image.version);
            if (lts === null && image.os === 'ubuntu' && m !== null && intval(m[1]) % 2 === 0) lts = image.name;
        }

        return found.map((image) => new ServerImage(image.name, image.name, image.os, image.version, 'x86', image.name === lts));
    }

    /** The account's dedicated servers, or none when the keys can't read them. */
    private async dedicatedNames(client: OVHcloudClient): Promise<string[]> {
        try {
            return (await client.list('dedicated/server')).filter((name): name is string => typeof name === 'string');
        } catch (e) {
            if (e instanceof IntegrationFailed && [IntegrationFailed.PERMISSION, IntegrationFailed.NOT_FOUND].includes(e.reason)) return [];
            throw e;
        }
    }

    private async dedicatedServer(integration: Integration, client: OVHcloudClient, name: string): Promise<Server | null> {
        const path = 'dedicated/server/' + rawurlencode(name);
        let server: Row;
        try {
            server = await client.get(path);
        } catch (e) {
            if (e instanceof IntegrationFailed && [IntegrationFailed.PERMISSION, IntegrationFailed.NOT_FOUND].includes(e.reason)) return null;
            throw e;
        }

        const hardware = await Cache.remember<Hardware>(
            `integrations:${integration.id}:ovh-dedicated:` + createHash('sha1').update(name, 'utf8').digest('hex'),
            now().addDay(),
            async () => {
                const read = async (part: string): Promise<unknown> => {
                    try {
                        return await client.get(path + '/' + part);
                    } catch (e) {
                        if (e instanceof IntegrationFailed) return {};
                        throw e;
                    }
                };
                const specs = row(await read('specifications/hardware'));
                let ipv6: string | null = null;
                for (const block of values(await read('ips'))) {
                    if (typeof block === 'string' && block.includes(':')) ipv6 ??= block;
                }
                let disk = 0;
                for (const group of values(specs.diskGroups ?? [])) {
                    if (isArrayValue(group)) disk += intval(group.numberOfDisks ?? 1) * OVHcloudProvider.gigabytes(group.diskSize ?? null);
                }

                return {
                    label: typeof specs.description === 'string' ? specs.description : null,
                    cores: intval(specs.numberOfProcessors ?? 1) * intval(specs.coresPerProcessor ?? 0),
                    memoryGb: phpRound(OVHcloudProvider.gigabytes(specs.memorySize ?? null), 2),
                    diskGb: Math.trunc(phpRound(disk)),
                    architecture: strval(specs.processorArchitecture ?? '').toLowerCase().includes('arm') ? 'arm' : 'x86',
                    ipv6,
                };
            },
        );

        const datacenter = strval(server.datacenter ?? '').toLowerCase();
        const letters = /^[a-z]+/.exec(datacenter)?.[0] ?? '';
        const range = strval(server.commercialRange ?? '');
        const ip = typeof server.ip === 'string' && filterIp(server.ip, { v4: true }) ? server.ip : null;
        let status = 'other';
        if (['error', 'hacked', 'hackedBlocked'].includes(strval(server.state ?? 'ok'))) status = 'other';
        else if ((server.powerState ?? null) === 'poweron') status = 'running';
        else if ((server.powerState ?? null) === 'poweroff') status = 'off';

        return new Server(
            OVHcloudProvider.DEDICATED + name,
            strval(server.name ?? name),
            status,
            range,
            hardware.label ?? (range === '' ? Provider.t('Dedicated server') : range),
            hardware.cores,
            hardware.memoryGb,
            hardware.diskGb,
            datacenter,
            PLACES[letters.toUpperCase()] ?? null,
            COUNTRIES[letters] ?? null,
            ip,
            hardware.ipv6,
            hardware.architecture,
        );
    }

    private static gigabytes(size: unknown): number {
        if (!isArrayValue(size) || !isNumeric(size.value ?? null)) return 0;
        const unit = strval(size.unit ?? 'GB').toUpperCase();

        return floatval(size.value) * (unit === 'TB' ? 1000 : unit === 'MB' ? 1 / 1024 : 1);
    }

    private toServer(i: Row, flavor: Flavor | null, regions: Map<string, ServerLocation>): Server {
        const address = (version: number): string | null => {
            for (const ip of values(i.ipAddresses ?? [])) {
                if (isArrayValue(ip) && (ip.type ?? null) === 'public' && intval(ip.version ?? 0) === version && typeof ip.ip === 'string') return ip.ip;
            }

            return null;
        };
        const ipv6 = address(6);
        const region = regions.get(strval(i.region ?? '')) ?? null;

        return new Server(
            strval(i.id ?? ''),
            strval(i.name ?? ''),
            OVHcloudProvider.status(strval(i.status ?? '')),
            flavor?.name ?? '',
            flavor?.name ?? '',
            flavor?.vcpus ?? 0,
            flavor?.ram ?? 0,
            flavor?.disk ?? 0,
            strval(i.region ?? ''),
            region?.city ?? null,
            region === null || region.country === '' ? null : region.country,
            address(4),
            ipv6 === null ? null : ipv6 + '/128',
            'x86',
            isset(i.created) ? strval(i.created) : null,
        );
    }

    private static status(status: string): string {
        if (['ACTIVE', 'VERIFY_RESIZE', 'SNAPSHOTTING'].includes(status)) return 'running';
        if (['BUILD', 'BUILDING', 'REBOOT', 'HARD_REBOOT', 'REBUILD', 'RESUMING', 'UNSHELVING', 'PASSWORD'].includes(status)) return 'starting';
        if (['SHUTOFF', 'STOPPED', 'SHELVED', 'SHELVED_OFFLOADED', 'SUSPENDED', 'PAUSED'].includes(status)) return 'off';
        if (status === 'SHELVING') return 'stopping';
        if (['DELETING', 'DELETED', 'SOFT_DELETED'].includes(status)) return 'deleting';

        return 'other';
    }

    private toSnapshot(image: Row): Snapshot {
        const size = isNumeric(image.size ?? null) && floatval(image.size) > 0 ? phpRound(floatval(image.size), 2) : null;
        const disk = isNumeric(image.minDisk ?? null) && intval(image.minDisk) > 0 ? intval(image.minDisk) : null;
        const status = image.status ?? null;
        let state: string;
        if (status === 'active') state = 'available';
        else if (status === null || ['queued', 'saving', 'uploading', 'importing'].includes(strval(status))) state = 'creating';
        else state = strval(status);

        return new Snapshot(strval(image.id ?? ''), strval(image.name ?? ''), state, size, disk, isset(image.creationDate) ? strval(image.creationDate) : null);
    }
}
