/**
 * App\Support\Integrations\Aws\AwsProvider: Amazon EC2. An IAM access key reaches every
 * region, so servers are listed in the regions picked on the account page. Ids carry
 * their region ("eu-west-2_i-0abc…", "eu-west-2_snap-0abc…") because every EC2 call is
 * made to one region. EC2 has no action objects, so changes are followed by watching
 * the instance, and snapshots are EBS snapshots of the root volume.
 *
 *   await new AwsProvider().servers(integration);
 *   AwsProvider.split('eu-west-2_i-0abc')   // ['eu-west-2', 'i-0abc']
 */
import { Cache } from '@/server/laravel/cache';
import { now } from '@/server/laravel/clock';
import { floatval, intval, strval } from '@/server/laravel/php';
import { Str } from '@/server/laravel/str';
import type { Integration } from '@/server/models/Integration';
import { Capability } from '../Capability';
import { chunk, dig, isArrayValue, isNumeric, phpRound, type Row, spaceship, strcmp, strnatcasecmp, values } from '../cloud';
import { ConnectedAccount } from '../ConnectedAccount';
import { ConnectField } from '../ConnectField';
import { IntegrationFailed } from '../IntegrationFailed';
import { mbSubstr } from '../php';
import { Provider, type ProviderContract } from '../Provider';
import { ActionState } from '../Servers/ActionState';
import type { ChoosesRegions } from '../Servers/ChoosesRegions';
import { CloudInit } from '../Servers/CloudInit';
import type { ManagesServers } from '../Servers/ManagesServers';
import type { NewServer } from '../Servers/NewServer';
import { Server } from '../Servers/Server';
import { ServerImage } from '../Servers/ServerImage';
import type { ServerLocation } from '../Servers/ServerLocation';
import { ServerPlans } from '../Servers/ServerPlans';
import { ServerRules } from '../Servers/ServerRules';
import { type ServerPrice, ServerType } from '../Servers/ServerType';
import { Snapshot } from '../Servers/Snapshot';
import { SshKey } from '../Servers/SshKey';
import { StartedServer } from '../Servers/StartedServer';
import { AwsClient } from './AwsClient';
import { AwsPrices } from './AwsPrices';
import { AwsRegions } from './AwsRegions';
import { LoadBalancerLeftBehind } from '../LoadBalancers/LoadBalancerLeftBehind';
import type { LoadBalancerSpec } from '../LoadBalancers/LoadBalancerSpec';
import type { LoadBalancerTarget } from '../LoadBalancers/LoadBalancerTarget';
import type { ManagesLoadBalancers } from '../LoadBalancers/ManagesLoadBalancers';
import { ProvisionedLoadBalancer } from '../LoadBalancers/ProvisionedLoadBalancer';

/** An instance type ServerOS offers, as regionTypes() keeps it. */
interface Spec {
    name: string;
    vcpus: number;
    memoryGb: number;
    architecture: string;
    cpu: string;
}

interface KeyPair {
    name: string;
    fingerprint: string | null;
    publicKey: string | null;
}

const LARGEST = 64;

const LISTED_STATES = ['pending', 'running', 'shutting-down', 'stopping', 'stopped'];

export class AwsProvider extends Provider implements ChoosesRegions, ManagesLoadBalancers, ManagesServers {
    static readonly SECURITY_GROUP = 'serveros';

    static readonly TAG = 'ManagedBy';

    static readonly TAG_VALUE = 'ServerOS';

    static readonly DISK_GB = 20;

    /** The instance families ServerOS offers: burstable, then general purpose, compute and memory, Intel, AMD and Graviton. */
    static readonly FAMILIES = ['t3', 't3a', 't4g', 'm7i', 'm7i-flex', 'm7a', 'm7g', 'c7i', 'c7g', 'r7i', 'r7g'];

    /** Canonical's public SSM parameters for the current Ubuntu 24.04 LTS AMI, by architecture. */
    static readonly UBUNTU: Record<string, string> = {
        x86: '/aws/service/canonical/ubuntu/server/24.04/stable/current/amd64/hvm/ebs-gp3/ami-id',
        arm: '/aws/service/canonical/ubuntu/server/24.04/stable/current/arm64/hvm/ebs-gp3/ami-id',
    };

    /** The EC2 and SSM actions ServerOS uses, for the policy on the connect form. */
    static readonly ACTIONS = [
        'ec2:DescribeRegions',
        'ec2:DescribeInstances',
        'ec2:DescribeInstanceTypes',
        'ec2:DescribeInstanceTypeOfferings',
        'ec2:DescribeVolumes',
        'ec2:DescribeAddresses',
        'ec2:DescribeKeyPairs',
        'ec2:DescribeImages',
        'ec2:DescribeVpcs',
        'ec2:DescribeSubnets',
        'ec2:DescribeSecurityGroups',
        'ec2:CreateSecurityGroup',
        'ec2:AuthorizeSecurityGroupIngress',
        'ec2:RunInstances',
        'ec2:CreateTags',
        'ec2:StartInstances',
        'ec2:StopInstances',
        'ec2:RebootInstances',
        'ec2:ModifyInstanceAttribute',
        'ec2:TerminateInstances',
        'ec2:DescribeSnapshots',
        'ec2:CreateSnapshot',
        'ec2:DeleteSnapshot',
        'pricing:GetProducts',
        'elasticloadbalancing:DescribeLoadBalancers',
        'elasticloadbalancing:CreateLoadBalancer',
        'elasticloadbalancing:DeleteLoadBalancer',
        'elasticloadbalancing:AddTags',
        'elasticloadbalancing:DescribeTargetGroups',
        'elasticloadbalancing:CreateTargetGroup',
        'elasticloadbalancing:ModifyTargetGroup',
        'elasticloadbalancing:DeleteTargetGroup',
        'elasticloadbalancing:RegisterTargets',
        'elasticloadbalancing:DeregisterTargets',
        'elasticloadbalancing:DescribeTargetHealth',
        'elasticloadbalancing:CreateListener',
        'elasticloadbalancing:DeleteListener',
    ];

    override readonly contracts: readonly ProviderContract[] = ['ChoosesRegions', 'ManagesLoadBalancers', 'ManagesServers'];

    key(): string {
        return 'aws';
    }

    name(): string {
        return 'AWS';
    }

    fields(): ConnectField[] {
        return [
            new ConnectField({
                key: 'access_key_id',
                label: Provider.t('Access key ID'),
                secret: false,
                help: Provider.t(
                    'In the IAM console, add a user for ServerOS with this policy as its only permissions, then make an access key for it under Security credentials (an application running outside AWS).',
                ),
                link: 'https://console.aws.amazon.com/iam/home#/users',
                linkLabel: Provider.t('Open IAM'),
                placeholder: 'AKIA…',
                rules: ['required', 'string', 'min:16', 'max:128', 'regex:/^[A-Z0-9]+$/'],
                snippet: AwsProvider.policy(),
                snippetLabel: Provider.t('IAM policy'),
            }),
            new ConnectField({
                key: 'secret_access_key',
                label: Provider.t('Secret access key'),
                placeholder: Provider.t('Paste the secret'),
                rules: ['required', 'string', 'min:16', 'max:128', 'regex:/^\\S+$/'],
            }),
            new ConnectField({
                key: 'region',
                label: Provider.t('Default region'),
                secret: false,
                help: Provider.t('New instances go here first, and ServerOS looks for instances here. Add more regions on the account page.'),
                rules: ['required', 'string', 'in:' + AwsRegions.codes().join(',')],
                value: 'us-east-1',
                options: AwsRegions.options(),
            }),
        ];
    }

    /** The IAM policy on the connect form: PHP's pretty JSON, with two-space indents. */
    static policy(): string {
        return JSON.stringify(
            {
                Version: '2012-10-17',
                Statement: [
                    { Effect: 'Allow', Action: AwsProvider.ACTIONS, Resource: '*' },
                    { Effect: 'Allow', Action: 'ssm:GetParameter', Resource: 'arn:aws:ssm:*::parameter/aws/service/canonical/ubuntu/*' },
                ],
            },
            null,
            2,
        );
    }

    capabilities(): Capability[] {
        return [Capability.Servers, Capability.CreateServers, Capability.Resize, Capability.Power, Capability.Snapshots, Capability.DeleteServers, Capability.LoadBalancers];
    }

    override describe(capability: Capability): string {
        switch (capability) {
            case Capability.Servers:
                return Provider.t('Matches EC2 instances in the regions you pick to your machines by public IP address, and lists the ones that aren’t in ServerOS yet.');
            case Capability.CreateServers:
                return Provider.t(
                    'Makes an EC2 instance from the latest Ubuntu 24.04 LTS, with a public IP address and a “serveros” security group for SSH, HTTP and HTTPS. It installs ServerOS as it starts, so it joins on its own.',
                );
            case Capability.Resize:
                return Provider.t('Stops a linked instance, changes its instance type and starts it again. Its EBS disk stays as it is.');
            case Capability.Power:
                return Provider.t('Restarts a linked instance, or stops it and starts it again, even when its daemon is offline.');
            case Capability.Snapshots:
                return Provider.t('Takes, lists and deletes EBS snapshots of a linked instance’s root volume, without stopping it.');
            case Capability.DeleteServers:
                return Provider.t('Terminates a linked instance for good. Volumes set to stay after it ends, and Elastic IP addresses, stay in the account.');
            default:
                return super.describe(capability);
        }
    }

    async verify(credentials: Record<string, string>): Promise<ConnectedAccount> {
        const region = credentials.region ?? '';
        if (!AwsRegions.valid(region)) {
            throw new IntegrationFailed(Provider.t('Pick a region from the list.'), IntegrationFailed.INVALID, null, 'region');
        }
        const client = new AwsClient(credentials.access_key_id ?? '', credentials.secret_access_key ?? '');
        const identity = (await client.sts(region, 'GetCallerIdentity')).GetCallerIdentityResult;
        const who: Row = isArrayValue(identity) ? identity : {};
        const enabled = await AwsProvider.enabledRegions(client, region);
        if (!enabled.includes(region)) {
            throw new IntegrationFailed(
                Provider.t(':region isn’t turned on for this AWS account. Pick another, or turn it on under Account › AWS Regions.', { region: AwsRegions.label(region) }),
                IntegrationFailed.INVALID,
                null,
                'region',
            );
        }
        const account = typeof who.Account === 'string' ? who.Account : '';

        return new ConnectedAccount(account === '' ? 'AWS' : 'AWS ' + account, {
            account: account === '' ? null : account,
            arn: typeof who.Arn === 'string' && who.Arn !== '' ? who.Arn : null,
            region,
        });
    }

    override async summary(integration: Integration): Promise<string> {
        const count = intval(integration.meta?.servers ?? 0);
        return count === 1 ? Provider.t('1 instance') : Provider.t(':count instances', { count });
    }

    override async facts(integration: Integration): Promise<{ label: string; value: string }[]> {
        const meta = integration.meta ?? {};
        const regions = this.chosenRegions(integration).map((code) => AwsRegions.location(code).city);

        return [
            typeof meta.account === 'string' ? { label: Provider.t('AWS account'), value: meta.account } : null,
            typeof meta.arn === 'string' ? { label: Provider.t('IAM identity'), value: meta.arn.replace(/^arn:[^:]+:[^:]+::\d+:/, '') } : null,
            { label: Provider.t('Default region'), value: AwsRegions.label(this.defaultRegion(integration)) },
            { label: Provider.t('Looks in'), value: regions.join(', ') },
            { label: Provider.t('Instances'), value: String(intval(meta.servers ?? 0)) },
        ].filter((fact): fact is { label: string; value: string } => fact !== null);
    }

    async regions(integration: Integration): Promise<ServerLocation[]> {
        const cached = await Cache.remember<string[]>(`integrations:${integration.id}:aws:regions`, now().addDay(), async () =>
            AwsProvider.enabledRegions(this.client(integration), this.defaultRegion(integration)),
        );
        const codes = values(cached).filter((code): code is string => typeof code === 'string');

        return AwsRegions.sort(codes).map((code) => AwsRegions.location(code));
    }

    chosenRegions(integration: Integration): string[] {
        const fallback = this.defaultRegion(integration);
        const picked = values(integration.setting('regions', []))
            .map(strval)
            .filter((code) => AwsRegions.valid(code) && code !== fallback);

        return [fallback, ...AwsRegions.sort(picked)];
    }

    defaultRegion(integration: Integration): string {
        const region = integration.credential('region');

        return AwsRegions.valid(region) ? region : 'us-east-1';
    }

    async servers(integration: Integration): Promise<Server[]> {
        const client = this.client(integration);
        const servers: Server[] = [];
        for (const region of this.chosenRegions(integration)) {
            const instances: Row[] = [];
            for (const reservation of await client.ec2All(region, 'DescribeInstances', AwsClient.filters({ 'instance-state-name': LISTED_STATES }), 'reservationSet')) {
                instances.push(...AwsClient.items(reservation.instancesSet ?? null));
            }
            servers.push(...(await this.toServers(client, region, instances, await this.elasticIps(client, region))));
        }

        return servers;
    }

    async server(integration: Integration, id: string): Promise<Server | null> {
        const [region, instanceId] = AwsProvider.split(id);
        const client = this.client(integration);
        const instance = await this.instance(client, region, instanceId);
        if (instance === null) return null;
        const fixed = AwsClient.items((await client.ec2(region, 'DescribeAddresses', AwsClient.filters({ 'instance-id': instanceId }))).addressesSet ?? null);

        return (
            (
                await this.toServers(
                    client,
                    region,
                    [instance],
                    fixed.map((a) => a.publicIp ?? null).filter((ip): ip is string => typeof ip === 'string'),
                )
            )[0] ?? null
        );
    }

    async plans(integration: Integration): Promise<ServerPlans> {
        const regions = this.chosenRegions(integration);

        return ServerPlans.fromArray(
            await Cache.remember<Row>(`integrations:${integration.id}:plans:` + regions.join(','), now().addMinutes(10), async () => {
                const client = this.client(integration);
                const types: Record<string, Spec & { locations: string[]; prices: Record<string, ServerPrice> }> = {};
                const keys = new Map<string, SshKey>();
                for (const region of regions) {
                    const here = await this.regionTypes(integration, client, region);
                    const prices = await AwsPrices.in(client, region, Object.keys(here));
                    for (const [name, spec] of Object.entries(here)) {
                        types[name] ??= { ...spec, locations: [], prices: {} };
                        types[name].locations.push(region);
                        if (prices[name] !== undefined) types[name].prices[region] = prices[name];
                    }
                    for (const pair of await this.keyPairs(client, region)) {
                        if (!keys.has(pair.name)) keys.set(pair.name, new SshKey(pair.name, pair.name, pair.fingerprint));
                    }
                }

                const made = Object.values(types).map((spec) => AwsProvider.type(spec, AwsProvider.DISK_GB));
                made.sort((a, b) =>
                    spaceship([a.cpu !== 'shared', a.architecture !== 'x86', a.cores, a.memoryGb, a.name], [b.cpu !== 'shared', b.architecture !== 'x86', b.cores, b.memoryGb, b.name]),
                );
                const sortedKeys = [...keys.entries()].sort(([a], [b]) => strnatcasecmp(a, b)).map(([, key]) => key);

                return new ServerPlans(
                    regions.map((code) => AwsRegions.location(code)),
                    made,
                    [new ServerImage('ubuntu-24.04-x86', 'Ubuntu 24.04 LTS', 'ubuntu', '24.04', 'x86', true), new ServerImage('ubuntu-24.04-arm', 'Ubuntu 24.04 LTS', 'ubuntu', '24.04', 'arm', true)],
                    sortedKeys,
                    'USD',
                ).toArray();
            }),
        );
    }

    async create(integration: Integration, server: NewServer, userData: string): Promise<StartedServer> {
        const region = server.location;
        if (!this.chosenRegions(integration).includes(region)) {
            throw new IntegrationFailed(Provider.t('Pick one of the regions ServerOS looks in.'));
        }
        const type = (await this.plans(integration)).type(server.type);
        if (type === null) throw new IntegrationFailed(Provider.t('That instance type can’t be made here. Pick another.'));
        const client = this.client(integration);

        const parameter = await client.ssm(region, 'GetParameter', { Name: AwsProvider.UBUNTU[type.architecture] ?? AwsProvider.UBUNTU.x86 });
        const value = dig(parameter, 'Parameter', 'Value');
        const ami = typeof value === 'string' ? value : '';
        if (!ami.startsWith('ami-')) {
            throw new IntegrationFailed(Provider.t('AWS didn’t say which Ubuntu image to use in :region. Try again in a minute.', { region }));
        }
        const image = AwsClient.items((await client.ec2(region, 'DescribeImages', { ImageId: [ami] })).imagesSet ?? null)[0] ?? {};
        const vpc = await this.defaultVpc(client, region);
        const subnet = await this.subnetFor(client, region, vpc, type.name);
        const group = await this.securityGroup(client, region, vpc);
        const [keyName, publicKeys] = await this.keysFor(integration, client, region, server.keys);

        const tags = [
            { Key: 'Name', Value: server.name },
            { Key: AwsProvider.TAG, Value: AwsProvider.TAG_VALUE },
        ];
        const body = await client.ec2(
            region,
            'RunInstances',
            {
                ImageId: ami,
                InstanceType: type.name,
                MinCount: 1,
                MaxCount: 1,
                ClientToken: Str.uuid(),
                KeyName: keyName,
                UserData: Buffer.from(CloudInit.withKeys(userData, publicKeys), 'utf8').toString('base64'),
                NetworkInterface: [{ DeviceIndex: 0, SubnetId: subnet, AssociatePublicIpAddress: true, DeleteOnTermination: true, SecurityGroupId: [group] }],
                BlockDeviceMapping: [
                    {
                        DeviceName: typeof image.rootDeviceName === 'string' && image.rootDeviceName !== '' ? image.rootDeviceName : '/dev/sda1',
                        Ebs: { VolumeSize: AwsProvider.DISK_GB, VolumeType: 'gp3', DeleteOnTermination: true },
                    },
                ],
                MetadataOptions: { HttpTokens: 'required', HttpEndpoint: 'enabled' },
                TagSpecification: [
                    { ResourceType: 'instance', Tag: tags },
                    { ResourceType: 'volume', Tag: tags },
                ],
            },
            true,
        );

        const instance = AwsClient.items(body.instancesSet ?? null)[0] ?? null;
        if (instance === null || typeof instance.instanceId !== 'string') {
            throw new IntegrationFailed(Provider.t('AWS didn’t say which instance it made. Check the EC2 console before trying again.'));
        }

        return new StartedServer(this.toServer(region, instance, { vcpus: type.cores, memoryGb: type.memoryGb }, AwsProvider.DISK_GB, false), null);
    }

    async resizeTypes(integration: Integration, server: Server): Promise<ServerType[]> {
        const [region, instanceId] = AwsProvider.split(server.id);
        const client = this.client(integration);
        const zone = dig(await this.instance(client, region, instanceId), 'placement', 'availabilityZone');
        const offered = typeof zone === 'string' ? await this.offeredIn(client, region, 'availability-zone', zone) : [];
        const here = await this.regionTypes(integration, client, region);
        const prices = await AwsPrices.in(client, region, Object.keys(here));

        const types: ServerType[] = [];
        for (const [name, spec] of Object.entries(here)) {
            if (name !== server.type && spec.architecture === (server.architecture ?? 'x86') && offered.includes(name)) {
                types.push(AwsProvider.type({ ...spec, locations: [region], prices: prices[name] !== undefined ? { [region]: prices[name] } : {} }, server.diskGb));
            }
        }
        types.sort((a, b) => spaceship([a.cpu !== 'shared', a.cores, a.memoryGb, a.name], [b.cpu !== 'shared', b.cores, b.memoryGb, b.name]));

        return types;
    }

    async resize(integration: Integration, id: string, type: string, _growDisk: boolean): Promise<string | null> {
        const [region, instanceId] = AwsProvider.split(id);
        await this.client(integration).ec2(region, 'ModifyInstanceAttribute', { InstanceId: instanceId, InstanceType: { Value: type } });

        return null;
    }

    rules(): ServerRules {
        return new ServerRules({
            resizeNeedsPowerOff: true,
            resizeDisk: ServerRules.DISK_KEPT,
            resizeDown: true,
            gracefulRestart: true,
            snapshotsPerServer: true,
            powerCycleSteps: true,
            stopChangesIp: true,
            rootPassword: false,
        });
    }

    async shutdown(integration: Integration, id: string): Promise<string | null> {
        return this.instanceAction(integration, id, 'StopInstances');
    }

    async powerOff(integration: Integration, id: string): Promise<string | null> {
        return this.instanceAction(integration, id, 'StopInstances', { Force: true });
    }

    async powerOn(integration: Integration, id: string): Promise<string | null> {
        return this.instanceAction(integration, id, 'StartInstances');
    }

    async reboot(integration: Integration, id: string): Promise<string | null> {
        return this.instanceAction(integration, id, 'RebootInstances');
    }

    // EC2 can't start an instance until it has stopped, so rules() has powerCycleSteps and ServerOperations does the waiting.
    async powerCycle(_integration: Integration, _id: string): Promise<string | null> {
        throw new Error('AWS power cycles run as a ServerOperations change.');
    }

    async action(_integration: Integration, _actionId: string): Promise<ActionState> {
        return new ActionState(ActionState.DONE);
    }

    async snapshots(integration: Integration, serverId: string): Promise<Snapshot[]> {
        const [region, instanceId] = AwsProvider.split(serverId);
        const client = this.client(integration);
        const volume = await this.rootVolume(client, region, instanceId);
        if (volume === null) return [];
        const rows = await client.ec2All(region, 'DescribeSnapshots', { Owner: ['self'], ...AwsClient.filters({ 'volume-id': volume }) }, 'snapshotSet');
        const snapshots = rows.map((s) => AwsProvider.toSnapshot(region, s));
        snapshots.sort((a, b) => strcmp(b.createdAt ?? '', a.createdAt ?? ''));

        return snapshots;
    }

    async snapshot(integration: Integration, serverId: string, name: string): Promise<Snapshot> {
        const [region, instanceId] = AwsProvider.split(serverId);
        const client = this.client(integration);
        const volume = await this.rootVolume(client, region, instanceId);
        if (volume === null) throw new IntegrationFailed(Provider.t('This instance has no EBS root volume to take a snapshot of.'));
        const body = await client.ec2(region, 'CreateSnapshot', {
            VolumeId: volume,
            Description: mbSubstr(name, 0, 255),
            TagSpecification: [
                {
                    ResourceType: 'snapshot',
                    Tag: [
                        { Key: 'Name', Value: name },
                        { Key: AwsProvider.TAG, Value: AwsProvider.TAG_VALUE },
                    ],
                },
            ],
        });

        return AwsProvider.toSnapshot(region, body);
    }

    async deleteSnapshot(integration: Integration, snapshotId: string): Promise<void> {
        const [region, id] = AwsProvider.split(snapshotId);
        await this.client(integration).ec2(region, 'DeleteSnapshot', { SnapshotId: id });
    }

    async delete(integration: Integration, id: string): Promise<void> {
        await this.instanceAction(integration, id, 'TerminateInstances');
    }

    /** The region and the EC2 id. */
    static split(id: string): [string, string] {
        const at = id.indexOf('_');
        const region = at === -1 ? '' : id.slice(0, at);
        if (!AwsRegions.valid(region)) {
            throw new IntegrationFailed(Provider.t('AWS can’t find it. It may have been deleted there.'), IntegrationFailed.NOT_FOUND);
        }

        return [region, id.slice(at + 1)];
    }

    static id(region: string, id: string): string {
        return region + '_' + id;
    }

    private client(integration: Integration): AwsClient {
        return new AwsClient(integration.credential('access_key_id'), integration.credential('secret_access_key'));
    }

    /** Starts, stops, reboots or terminates one instance. EC2 has no action to follow, so there's never an id to give back. */
    private async instanceAction(integration: Integration, id: string, action: string, extra: Row = {}): Promise<null> {
        const [region, instanceId] = AwsProvider.split(id);
        await this.client(integration).ec2(region, action, { InstanceId: [instanceId], ...extra });

        return null;
    }

    private static async enabledRegions(client: AwsClient, region: string): Promise<string[]> {
        const rows = AwsClient.items((await client.ec2(region, 'DescribeRegions')).regionInfo ?? null);

        return rows.map((r) => r.regionName ?? null).filter((code): code is string => typeof code === 'string' && AwsRegions.valid(code));
    }

    private async instance(client: AwsClient, region: string, instanceId: string): Promise<Row | null> {
        let body: Row;
        try {
            body = await client.ec2(region, 'DescribeInstances', { InstanceId: [instanceId] });
        } catch (e) {
            if (e instanceof IntegrationFailed && e.reason === IntegrationFailed.NOT_FOUND) return null;
            throw e;
        }
        const reservation = AwsClient.items(body.reservationSet ?? null)[0];
        const instance = AwsClient.items(reservation?.instancesSet ?? null)[0] ?? null;

        return instance === null || dig(instance, 'instanceState', 'name') === 'terminated' ? null : instance;
    }

    private async rootVolume(client: AwsClient, region: string, instanceId: string): Promise<string | null> {
        const instance = await this.instance(client, region, instanceId);
        if (instance === null) throw new IntegrationFailed(Provider.t('AWS can’t find it. It may have been deleted there.'), IntegrationFailed.NOT_FOUND);

        return AwsProvider.rootVolumeOf(instance);
    }

    private static rootVolumeOf(instance: Row): string | null {
        const root = instance.rootDeviceName ?? null;
        for (const mapping of AwsClient.items(instance.blockDeviceMapping ?? null)) {
            const volume = dig(mapping, 'ebs', 'volumeId');
            if ((mapping.deviceName ?? null) === root && typeof volume === 'string') return volume;
        }

        return null;
    }

    /** Public IPv4 addresses that are Elastic IPs. */
    private async elasticIps(client: AwsClient, region: string): Promise<string[]> {
        const rows = AwsClient.items((await client.ec2(region, 'DescribeAddresses')).addressesSet ?? null);

        return rows.map((a) => a.publicIp ?? null).filter((ip): ip is string => typeof ip === 'string');
    }

    private async toServers(client: AwsClient, region: string, instances: Row[], fixed: string[]): Promise<Server[]> {
        if (instances.length === 0) return [];
        const names = [...new Set(instances.map((i) => i.instanceType ?? null).filter((type): type is string => typeof type === 'string'))];
        const specs = await this.specs(client, region, names);
        const volumes = instances.map((i) => AwsProvider.rootVolumeOf(i)).filter((volume): volume is string => volume !== null && volume !== '');
        const sizes: Record<string, number> = {};
        for (const part of chunk(volumes, 200)) {
            for (const volume of AwsClient.items((await client.ec2(region, 'DescribeVolumes', { VolumeId: part })).volumeSet ?? null)) {
                sizes[strval(volume.volumeId ?? '')] = intval(volume.size ?? 0);
            }
        }

        return instances.map((i) =>
            this.toServer(
                region,
                i,
                specs[strval(i.instanceType ?? '')] ?? null,
                sizes[strval(AwsProvider.rootVolumeOf(i))] ?? 0,
                typeof i.ipAddress === 'string' && fixed.includes(i.ipAddress),
            ),
        );
    }

    private toServer(region: string, i: Row, spec: { vcpus: number; memoryGb: number } | null, diskGb: number, fixedIp: boolean): Server {
        const place = AwsRegions.location(region);
        const tags = AwsClient.tags(i);
        const ipv4 = typeof i.ipAddress === 'string' && i.ipAddress !== '' ? i.ipAddress : null;
        let ipv6: string | null = typeof i.ipv6Address === 'string' && i.ipv6Address !== '' ? i.ipv6Address : null;
        let created: string | null = null;
        for (const iface of AwsClient.items(i.networkInterfaceSet ?? null)) {
            const address = dig(iface, 'ipv6AddressesSet', 0, 'ipv6Address');
            ipv6 ??= typeof address === 'string' ? address : null;
            const attachTime = dig(iface, 'attachment', 'attachTime');
            if (strval(dig(iface, 'attachment', 'deviceIndex') ?? '') === '0' && typeof attachTime === 'string') created = attachTime;
        }
        const cores = spec?.vcpus ?? intval(dig(i, 'cpuOptions', 'coreCount') ?? 0) * Math.max(1, intval(dig(i, 'cpuOptions', 'threadsPerCore') ?? 1));

        return new Server(
            AwsProvider.id(region, strval(i.instanceId ?? '')),
            (tags.Name ?? '') !== '' ? tags.Name : strval(i.instanceId ?? ''),
            AwsProvider.status(dig(i, 'instanceState', 'name')),
            strval(i.instanceType ?? ''),
            strval(i.instanceType ?? ''),
            cores,
            floatval(spec?.memoryGb ?? 0),
            diskGb,
            region,
            place.city,
            place.country === '' ? null : place.country,
            ipv4,
            ipv6 === null ? null : ipv6 + '/128',
            (i.architecture ?? null) === 'arm64' ? 'arm' : 'x86',
            created ?? (typeof i.launchTime === 'string' ? i.launchTime : null),
            ipv4 === null ? null : fixedIp,
        );
    }

    private static status(state: unknown): string {
        switch (state) {
            case 'pending':
                return 'starting';
            case 'running':
                return 'running';
            case 'stopping':
                return 'stopping';
            case 'stopped':
                return 'off';
            case 'shutting-down':
            case 'terminated':
                return 'deleting';
            default:
                return 'other';
        }
    }

    /** vCPUs and memory of instance types, which are the same everywhere, so they're kept for a day. */
    private async specs(client: AwsClient, region: string, names: string[]): Promise<Record<string, { vcpus: number; memoryGb: number }>> {
        const specs: Record<string, { vcpus: number; memoryGb: number }> = {};
        const missing: string[] = [];
        for (const name of names) {
            const cached = await Cache.get<Row | null>('integrations:aws:type:' + name);
            if (cached !== null && typeof cached === 'object') {
                specs[name] = { vcpus: intval(cached.vcpus ?? 0), memoryGb: floatval(cached.memoryGb ?? 0) };
            } else {
                missing.push(name);
            }
        }
        for (const part of chunk(missing, 100)) {
            for (const row of await client.ec2All(region, 'DescribeInstanceTypes', { InstanceType: part }, 'instanceTypeSet', null)) {
                const spec = AwsProvider.spec(row);
                await Cache.put('integrations:aws:type:' + spec.name, { ...spec }, now().addDay());
                specs[spec.name] = { vcpus: spec.vcpus, memoryGb: spec.memoryGb };
            }
        }

        return specs;
    }

    /** The instance types ServerOS offers in a region, kept for a day. */
    private async regionTypes(integration: Integration, client: AwsClient, region: string): Promise<Record<string, Spec>> {
        const rows = await Cache.remember<Record<string, Spec>>(`integrations:${integration.id}:aws:types:${region}`, now().addDay(), async () => {
            const found: Record<string, Spec> = {};
            const list = await client.ec2All(
                region,
                'DescribeInstanceTypes',
                AwsClient.filters({
                    'instance-type': AwsProvider.FAMILIES.map((family) => family + '.*'),
                    'bare-metal': 'false',
                    'supported-usage-class': 'on-demand',
                    'supported-root-device-type': 'ebs',
                }),
                'instanceTypeSet',
                100,
            );
            for (const row of list) {
                const spec = AwsProvider.spec(row);
                if (spec.vcpus > 0 && spec.vcpus <= LARGEST) found[spec.name] = spec;
            }

            return found;
        });

        return Object.fromEntries(Object.entries(rows ?? {}).filter(([, spec]) => isArrayValue(spec)));
    }

    private static spec(row: Row): Spec {
        const name = strval(row.instanceType ?? '');
        const architectures = values(dig(row, 'processorInfo', 'supportedArchitectures'));
        const burstable = (row.burstablePerformanceSupported ?? null) === 'true' || name.includes('-flex.');

        return {
            name,
            vcpus: intval(dig(row, 'vCpuInfo', 'defaultVCpus') ?? 0),
            memoryGb: phpRound(intval(dig(row, 'memoryInfo', 'sizeInMiB') ?? 0) / 1024, 2),
            architecture: architectures.includes('arm64') ? 'arm' : 'x86',
            cpu: burstable ? 'shared' : 'dedicated',
        };
    }

    private static type(row: Spec & { locations?: string[]; prices?: Record<string, ServerPrice> }, diskGb: number): ServerType {
        const prices: Record<string, ServerPrice> = {};
        for (const [at, price] of Object.entries(row.prices ?? {})) {
            if (isArrayValue(price)) prices[at] = { monthly: floatval(price.monthly), hourly: floatval(price.hourly) };
        }

        return new ServerType(
            strval(row.name),
            strval(row.name),
            intval(row.vcpus),
            floatval(row.memoryGb),
            diskGb,
            strval(row.cpu),
            strval(row.architecture),
            'ebs',
            values(row.locations ?? []).map(strval),
            prices,
        );
    }

    /** Instance types of ours offered in one region or zone. */
    private async offeredIn(client: AwsClient, region: string, kind: string, location: string): Promise<string[]> {
        const rows = await client.ec2All(
            region,
            'DescribeInstanceTypeOfferings',
            { LocationType: kind, ...AwsClient.filters({ location, 'instance-type': AwsProvider.FAMILIES.map((family) => family + '.*') }) },
            'instanceTypeOfferingSet',
        );

        return rows.map((row) => row.instanceType ?? null).filter((type): type is string => typeof type === 'string');
    }

    private async keyPairs(client: AwsClient, region: string, includePublic = false): Promise<KeyPair[]> {
        const rows = AwsClient.items((await client.ec2(region, 'DescribeKeyPairs', includePublic ? { IncludePublicKey: true } : {})).keySet ?? null);

        return rows
            .filter((k) => typeof k.keyName === 'string' && k.keyName !== '')
            .map((k) => ({
                name: k.keyName as string,
                fingerprint: typeof k.keyFingerprint === 'string' ? k.keyFingerprint : null,
                publicKey: typeof k.publicKey === 'string' ? k.publicKey : null,
            }));
    }

    /**
     * The key pair to start the instance with (the first picked that's in its region), and
     * the public keys of the rest for cloud-init, since an instance starts with one key pair.
     */
    private async keysFor(integration: Integration, client: AwsClient, region: string, picked: string[]): Promise<[string | null, string[]]> {
        if (picked.length === 0) return [null, []];
        const known = new Map<string, string | null>();
        const here: string[] = [];
        for (const code of [region, ...this.chosenRegions(integration).filter((c) => c !== region)]) {
            for (const pair of await this.keyPairs(client, code, true)) {
                if (!known.has(pair.name) || known.get(pair.name) === null) known.set(pair.name, pair.publicKey);
                if (code === region) here.push(pair.name);
            }
            if (picked.every((name) => known.has(name))) break;
        }
        const keyName = picked.find((name) => here.includes(name)) ?? null;
        const others: string[] = [];
        for (const name of picked) {
            const key = known.get(name);
            if (name !== keyName && typeof key === 'string') others.push(key);
        }

        return [keyName, others];
    }

    private async defaultVpc(client: AwsClient, region: string): Promise<string> {
        const vpc = dig(AwsClient.items((await client.ec2(region, 'DescribeVpcs', AwsClient.filters({ 'is-default': 'true' }))).vpcSet ?? null)[0], 'vpcId');
        if (typeof vpc !== 'string' || vpc === '') {
            throw new IntegrationFailed(
                Provider.t(':region has no default VPC, so ServerOS has nowhere to put the instance. Make one in the VPC console (Actions › Create default VPC), or pick another region.', {
                    region: AwsRegions.label(region),
                }),
            );
        }

        return vpc;
    }

    private async subnetFor(client: AwsClient, region: string, vpc: string, type: string): Promise<string> {
        const zones = await this.offeredInZones(client, region, type);
        const subnets = AwsClient.items((await client.ec2(region, 'DescribeSubnets', AwsClient.filters({ 'vpc-id': vpc, 'default-for-az': 'true' }))).subnetSet ?? null);
        subnets.sort((a, b) => strcmp(strval(a.availabilityZone ?? ''), strval(b.availabilityZone ?? '')));
        for (const subnet of subnets) {
            if (zones.includes(subnet.availabilityZone as string) && (subnet.state ?? 'available') === 'available' && typeof subnet.subnetId === 'string') return subnet.subnetId;
        }

        throw new IntegrationFailed(Provider.t('AWS doesn’t offer :type in a zone of :region that has a default subnet. Pick another type.', { type, region: AwsRegions.label(region) }));
    }

    private async offeredInZones(client: AwsClient, region: string, type: string): Promise<string[]> {
        const rows = await client.ec2All(region, 'DescribeInstanceTypeOfferings', { LocationType: 'availability-zone', ...AwsClient.filters({ 'instance-type': type }) }, 'instanceTypeOfferingSet');

        return rows.map((row) => row.location ?? null).filter((location): location is string => typeof location === 'string');
    }

    // The group is made once per VPC with SSH, HTTP and HTTPS open; rules someone changes there afterwards are left alone.
    private async securityGroup(client: AwsClient, region: string, vpc: string): Promise<string> {
        const found =
            AwsClient.items((await client.ec2(region, 'DescribeSecurityGroups', AwsClient.filters({ 'vpc-id': vpc, 'group-name': AwsProvider.SECURITY_GROUP }))).securityGroupInfo ?? null)[0] ??
            null;
        let id = found !== null && typeof found.groupId === 'string' ? found.groupId : null;
        if (id === null) {
            const made = await client.ec2(region, 'CreateSecurityGroup', {
                GroupName: AwsProvider.SECURITY_GROUP,
                GroupDescription: 'ServerOS machines: SSH, HTTP and HTTPS',
                VpcId: vpc,
                TagSpecification: [
                    {
                        ResourceType: 'security-group',
                        Tag: [
                            { Key: 'Name', Value: AwsProvider.SECURITY_GROUP },
                            { Key: AwsProvider.TAG, Value: AwsProvider.TAG_VALUE },
                        ],
                    },
                ],
            });
            if (typeof made.groupId !== 'string') throw new IntegrationFailed(Provider.t('AWS didn’t say which security group it made. Try again.'));
            id = made.groupId;
        }
        if (found === null || AwsClient.items(found.ipPermissions ?? null).length === 0) {
            await client.ec2(region, 'AuthorizeSecurityGroupIngress', {
                GroupId: id,
                IpPermissions: [22, 80, 443].map((port) => ({
                    IpProtocol: 'tcp',
                    FromPort: port,
                    ToPort: port,
                    IpRanges: [{ CidrIp: '0.0.0.0/0' }],
                    Ipv6Ranges: [{ CidrIpv6: '::/0' }],
                })),
            });
        }

        return id;
    }

    private static toSnapshot(region: string, s: Row): Snapshot {
        const tags = AwsClient.tags(s);
        const size = isNumeric(s.volumeSize ?? null) ? intval(s.volumeSize) : null;
        const status = s.status ?? null;

        return new Snapshot(
            AwsProvider.id(region, strval(s.snapshotId ?? '')),
            (tags.Name ?? '') !== '' ? tags.Name : strval(s.description ?? ''),
            status === 'completed' ? 'available' : status === 'pending' ? 'creating' : status === 'error' ? 'failed' : strval(s.status ?? 'creating'),
            null,
            size,
            typeof s.startTime === 'string' ? s.startTime : null,
        );
    }

    async loadBalancerRegions(integration: Integration): Promise<{ id: string; name: string }[]> {
        return (await this.regions(integration)).map((loc) => ({ id: loc.name, name: loc.city + ' (' + loc.name + ')' }));
    }

    async createLoadBalancer(integration: Integration, spec: LoadBalancerSpec): Promise<ProvisionedLoadBalancer> {
        const client = this.client(integration);
        const region = spec.region;

        const vpcs = AwsClient.items((await client.ec2(region, 'DescribeVpcs', AwsClient.filters({ 'is-default': 'true' }))).vpcSet ?? null);
        const vpcId = vpcs[0]?.vpcId;
        if (typeof vpcId !== 'string') {
            throw new IntegrationFailed(Provider.t('AWS has no default VPC in :region for a load balancer.', { region: AwsRegions.label(region) }));
        }

        const subnets = AwsClient.items((await client.ec2(region, 'DescribeSubnets', AwsClient.filters({ 'vpc-id': vpcId, 'default-for-az': 'true' }))).subnetSet ?? null);
        const subnetIds: string[] = [];
        const seenAz = new Set<string>();
        for (const subnet of subnets) {
            const id = typeof subnet.subnetId === 'string' ? subnet.subnetId : null;
            const az = typeof subnet.availabilityZone === 'string' ? subnet.availabilityZone : null;
            if (id !== null && az !== null && !seenAz.has(az)) {
                seenAz.add(az);
                subnetIds.push(id);
            }
        }
        const isNetwork = spec.protocol === 'tcp';
        if (subnetIds.length === 0 || (!isNetwork && subnetIds.length < 2)) {
            throw new IntegrationFailed(
                Provider.t('AWS needs at least two default subnets in different availability zones in :region to create an Application Load Balancer.', { region: AwsRegions.label(region) }),
            );
        }

        // Target EC2 instance IDs when every target is a linked instance in this region; otherwise use IP targets.
        const instanceTargets = spec.targets.map((target) => this.awsInstanceIdInRegion(target, region)).filter((id): id is string => id !== null);
        const targetType = instanceTargets.length === spec.targets.length && instanceTargets.length > 0 ? 'instance' : 'ip';
        const proto = isNetwork ? 'TCP' : 'HTTP';

        const tgName = ((spec.name + '-tg').replace(/[^a-zA-Z0-9-]/g, '-') || 'serveros-tg').slice(0, 32);
        const lbName = (trimDashes(spec.name.replace(/[^a-zA-Z0-9-]/g, '-')) || 'serveros-lb').slice(0, 32);
        const securityGroup = isNetwork ? null : await this.securityGroup(client, region, vpcId);
        let tgArn: string | null = null;
        let lbArn: string | null = null;
        let dnsName: string | null;
        let listenerArn: string;

        // Four calls make one load balancer: if a later one fails, what the
        // earlier ones made is deleted again, or, when even that fails,
        // handed back (LoadBalancerLeftBehind) so it's never forgotten.
        try {
            const tgBody = await client.elb(region, 'CreateTargetGroup', {
                Name: trimDashes(tgName),
                Protocol: proto,
                Port: spec.targetPort,
                VpcId: vpcId,
                TargetType: targetType,
                HealthCheckProtocol: proto,
                HealthCheckPort: String(spec.healthPort),
                ...(isNetwork ? {} : { HealthCheckPath: spec.healthPath }),
            });
            const tg = AwsClient.items(dig(tgBody, 'CreateTargetGroupResult', 'TargetGroups'))[0] ?? {};
            if (typeof tg.TargetGroupArn !== 'string') throw new IntegrationFailed(Provider.t('AWS didn’t return a target group ARN.'));
            tgArn = tg.TargetGroupArn;

            const awsTargets = this.awsTargetDescriptors(spec.targets, targetType, region, spec.targetPort);
            if (awsTargets.length > 0) {
                await client.elb(region, 'RegisterTargets', { TargetGroupArn: tgArn, Targets: { member: awsTargets } });
            }

            const lbParams: Row = {
                Name: lbName,
                Type: isNetwork ? 'network' : 'application',
                Scheme: 'internet-facing',
                Subnets: { member: subnetIds },
                Tags: { member: [{ Key: AwsProvider.TAG, Value: AwsProvider.TAG_VALUE }] },
            };
            if (securityGroup !== null) lbParams.SecurityGroups = { member: [securityGroup] };
            const lbBody = await client.elb(region, 'CreateLoadBalancer', lbParams);
            const lb = AwsClient.items(dig(lbBody, 'CreateLoadBalancerResult', 'LoadBalancers'))[0] ?? {};
            if (typeof lb.LoadBalancerArn !== 'string') throw new IntegrationFailed(Provider.t('AWS didn’t return a load balancer ARN.'));
            lbArn = lb.LoadBalancerArn;
            dnsName = typeof lb.DNSName === 'string' ? lb.DNSName : null;

            const listenerBody = await client.elb(region, 'CreateListener', {
                LoadBalancerArn: lbArn,
                Protocol: proto,
                Port: spec.listenPort,
                DefaultActions: { member: [{ Type: 'forward', TargetGroupArn: tgArn }] },
            });
            const listener = AwsClient.items(dig(listenerBody, 'CreateListenerResult', 'Listeners'))[0] ?? {};
            if (typeof listener.ListenerArn !== 'string') throw new IntegrationFailed(Provider.t('AWS didn’t return a listener ARN.'));
            listenerArn = listener.ListenerArn;
        } catch (e) {
            if (e instanceof IntegrationFailed) await this.undoCreate(integration, region, lbArn, tgArn, e);
            throw e;
        }

        return new ProvisionedLoadBalancer(lbArn, region, dnsName, tgArn, listenerArn, { target_type: targetType, health_path: isNetwork ? null : spec.healthPath });
    }

    /**
     * Deletes what a failed createLoadBalancer() made. What can't be deleted
     * is thrown back with the failure, for the panel to keep and retry.
     */
    private async undoCreate(integration: Integration, region: string, lbArn: string | null, tgArn: string | null, failure: IntegrationFailed): Promise<void> {
        if (lbArn === null && tgArn === null) return;
        try {
            await this.deleteLoadBalancer(integration, lbArn ?? '', region, tgArn);
        } catch (e) {
            if (!(e instanceof IntegrationFailed)) throw e;
            throw new LoadBalancerLeftBehind(failure, new ProvisionedLoadBalancer(lbArn ?? '', region, null, tgArn));
        }
    }

    async syncLoadBalancer(
        integration: Integration,
        externalId: string,
        spec: LoadBalancerSpec,
        poolId: string | null = null,
        monitorId: string | null = null,
        meta: Record<string, unknown> = {},
    ): Promise<ProvisionedLoadBalancer> {
        if (typeof poolId !== 'string' || poolId === '') return this.createLoadBalancer(integration, spec);
        const client = this.client(integration);
        const region = spec.region;
        const targetType = meta.target_type === 'instance' ? 'instance' : 'ip';

        let lbBody: Row;
        let healthBody: Row;
        try {
            lbBody = await client.elb(region, 'DescribeLoadBalancers', { LoadBalancerArns: { member: [externalId] } });
            healthBody = await client.elb(region, 'DescribeTargetHealth', { TargetGroupArn: poolId });
        } catch (e) {
            if (e instanceof IntegrationFailed && e.reason === IntegrationFailed.NOT_FOUND) return this.createLoadBalancer(integration, spec);
            throw e;
        }

        const have = new Map<string, { Id: string; Port: number }>();
        for (const desc of AwsClient.items(dig(healthBody, 'DescribeTargetHealthResult', 'TargetHealthDescriptions'))) {
            const id = dig(desc, 'Target', 'Id');
            const rawPort = dig(desc, 'Target', 'Port');
            const port = rawPort !== null ? intval(rawPort) : spec.targetPort;
            if (typeof id === 'string') have.set(id + ':' + port, { Id: id, Port: port });
        }

        const want = new Map<string, { Id: string; Port: number }>();
        for (const desc of this.awsTargetDescriptors(spec.targets, targetType, region, spec.targetPort)) {
            want.set(desc.Id + ':' + desc.Port, desc);
        }

        const toAdd = [...want].filter(([k]) => !have.has(k)).map(([, v]) => v);
        const toRemove = [...have].filter(([k]) => !want.has(k)).map(([, v]) => v);

        if (toAdd.length > 0) await client.elb(region, 'RegisterTargets', { TargetGroupArn: poolId, Targets: { member: toAdd } });
        if (toRemove.length > 0) await client.elb(region, 'DeregisterTargets', { TargetGroupArn: poolId, Targets: { member: toRemove } });
        // The deploy's health check moved: the target group checks the new path.
        const healthPath = spec.protocol === 'tcp' ? null : spec.healthPath;
        if (healthPath !== null && (meta.health_path ?? null) !== healthPath) {
            await client.elb(region, 'ModifyTargetGroup', { TargetGroupArn: poolId, HealthCheckPath: healthPath });
        }

        const lb = AwsClient.items(dig(lbBody, 'DescribeLoadBalancersResult', 'LoadBalancers'))[0] ?? {};
        const dnsName = typeof lb.DNSName === 'string' ? lb.DNSName : null;

        return new ProvisionedLoadBalancer(externalId, region, dnsName, poolId, monitorId, { target_type: targetType, health_path: healthPath });
    }

    async deleteLoadBalancer(
        integration: Integration,
        externalId: string,
        region: string,
        poolId: string | null = null,
        monitorId: string | null = null,
        _meta: Record<string, unknown> = {},
    ): Promise<void> {
        const client = this.client(integration);
        const ignore = async (work: () => Promise<unknown>): Promise<void> => {
            try {
                await work();
            } catch (e) {
                if (!(e instanceof IntegrationFailed) || e.reason !== IntegrationFailed.NOT_FOUND) throw e;
            }
        };

        if (typeof monitorId === 'string' && monitorId !== '') await ignore(() => client.elb(region, 'DeleteListener', { ListenerArn: monitorId }));
        if (externalId !== '') await ignore(() => client.elb(region, 'DeleteLoadBalancer', { LoadBalancerArn: externalId }));
        if (typeof poolId === 'string' && poolId !== '') await ignore(() => client.elb(region, 'DeleteTargetGroup', { TargetGroupArn: poolId }));
    }

    private awsInstanceIdInRegion(target: LoadBalancerTarget, region: string): string | null {
        if (typeof target.providerServerId !== 'string' || !target.providerServerId.startsWith(region + '_')) return null;
        const id = target.providerServerId.slice(region.length + 1);

        return id.startsWith('i-') ? id : null;
    }

    private awsTargetDescriptors(targets: LoadBalancerTarget[], targetType: string, region: string, port: number): { Id: string; Port: number }[] {
        const out: { Id: string; Port: number }[] = [];
        for (const target of targets) {
            if (targetType === 'instance') {
                const id = this.awsInstanceIdInRegion(target, region);
                if (id !== null) out.push({ Id: id, Port: port });
            } else {
                out.push({ Id: target.address, Port: port });
            }
        }

        return out;
    }
}

/** PHP's trim($value, '-'). */
function trimDashes(value: string): string {
    return value.replace(/^-+|-+$/g, '');
}
