/**
 * Mirrors tests/Support/FakeAws.php.
 *
 * A small stand-in for the AWS APIs ServerOS uses (EC2 and STS Query APIs,
 * SSM and the Price List Query API), so tests never call the real ones.
 * Every request must carry a well formed SigV4 Authorization header whose
 * signature checks out with the fake's secret, or it's turned down the way
 * AWS does. It keeps instances, volumes, snapshots, key pairs and security
 * groups per region, records every call, and can fail the next calls to an
 * action. Like EC2, changes show on an instance after a few reads.
 *
 *   const aws = FakeAws.install().instance('eu-west-2', FakeAws.instanceId(1), 'web-1', '198.51.100.7', { disk: 40 });
 *   aws.failNext('DescribeRegions', 403, 'UnauthorizedOperation', 'You are not authorized ...');
 *   expect(aws.called('ec2')).toEqual(['eu-west-2 DescribeInstances']);
 *   expect(aws.paramsOf('RunInstances')).toMatchObject({ InstanceType: 't3.small' });
 */
import { createHash } from 'node:crypto';
import { type FakeResponse, Http, type Request, phpJsonEncode } from '@/server/httpClient';
import { parseUri } from '@/server/httpClient/message';
import { intval, strval } from '@/server/laravel/php';
import { AwsSigner } from './support/AwsSigner';
import { arraySlice, base64DecodeStrict } from './support/cloudFakeArrays';
import { has, isEmptyArray, rawurldecode, toArray } from './support/phpFakeHelpers';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

type Params = Record<string, Json>;

interface KeyPair {
    keyName: string;
    keyFingerprint: string;
    publicKey: string;
}

interface Call {
    service: string;
    region: string;
    action: string;
    params: Params;
    authorization: string;
}

interface Failure {
    status: number;
    code: string;
    message: string;
}

/** vCPUs, MiB, architecture, burstable. */
type TypeInfo = [number, number, string, boolean];

const EC2_NS = 'http://ec2.amazonaws.com/doc/2016-11-15/';

const TYPES: Record<string, TypeInfo> = {
    't2.micro': [1, 1024, 'x86_64', true],
    't3.micro': [2, 1024, 'x86_64', true],
    't3.small': [2, 2048, 'x86_64', true],
    't3.medium': [2, 4096, 'x86_64', true],
    't4g.small': [2, 2048, 'arm64', true],
    'm7i.large': [2, 8192, 'x86_64', false],
    'm7g.large': [2, 8192, 'arm64', false],
    'c7i.xlarge': [4, 8192, 'x86_64', false],
    'm7i.48xlarge': [192, 786432, 'x86_64', false],
};

function md5(value: string): string {
    return createHash('md5').update(value, 'utf8').digest('hex');
}

/** sprintf('%014x', $n). */
function hex14(n: number): string {
    return n.toString(16).padStart(14, '0');
}

/** `$array[$key] ??= []` for a nested bucket, returning it. */
function bucket<T>(target: Record<string, T>, key: string, empty: () => NoInfer<T>): T {
    if (!Object.hasOwn(target, key)) {
        target[key] = empty();
    }
    return target[key];
}

/** PHP `===` between two lists of strings (or null). */
function sameList(a: string[] | undefined | null, b: string[]): boolean {
    return Array.isArray(a) && a.length === b.length && a.every((v, i) => v === b[i]);
}

/** PHP fnmatch() with no flags: `*`, `?`, `[...]` (`!` negates) and backslash escapes. */
function fnmatch(pattern: string, value: string): boolean {
    let source = '';
    for (let i = 0; i < pattern.length; i++) {
        const c = pattern[i];
        if (c === '*') {
            source += '[\\s\\S]*';
        } else if (c === '?') {
            source += '[\\s\\S]';
        } else if (c === '[') {
            const end = pattern.indexOf(']', i + 2);
            if (end === -1) {
                source += '\\[';
                continue;
            }
            let body = pattern.slice(i + 1, end);
            const negate = body.startsWith('!');
            if (negate) body = body.slice(1);
            source += '[' + (negate ? '^' : '') + body.replace(/[\\\]^]/g, '\\$&') + ']';
            i = end;
        } else if (c === '\\' && i + 1 < pattern.length) {
            source += pattern[++i].replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
        } else {
            source += c.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
        }
    }
    return new RegExp('^' + source + '$').test(value);
}

/** htmlspecialchars($value, ENT_XML1): only &, < and > (no quote flag is passed). */
function xmlEscape(value: string): string {
    return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export class FakeAws {
    static readonly KEY_ID = 'FAKEAWSKEYIDFORTESTS';

    static readonly SECRET = 'fake-aws-secret-for-tests';

    static readonly ACCOUNT = '123456789012';

    static readonly ARN = 'arn:aws:iam::123456789012:user/serveros';

    regions: string[] = ['us-east-1', 'eu-west-2', 'eu-central-1'];

    /** region => id => instance */
    instances: Record<string, Record<string, Json>> = {};

    /** region => volume id => size */
    volumes: Record<string, Record<string, number>> = {};

    snapshots: Record<string, Record<string, Json>> = {};

    addresses: Record<string, Json[]> = {};

    keyPairs: Record<string, KeyPair[]> = {};

    securityGroups: Record<string, Json[]> = {};

    defaultVpc = true;

    /** zone => instance types it doesn't offer */
    notInZone: Record<string, string[]> = {};

    /** on-demand Linux price an hour, the same in every region */
    prices: Record<string, number> = { 't3.micro': 0.0104, 't3.small': 0.0208, 't3.medium': 0.0416, 't4g.small': 0.0168, 'm7i.large': 0.1008, 'm7g.large': 0.0816, 'c7i.xlarge': 0.1785 };

    pricingAllowed = true;

    calls: Call[] = [];

    settlePolls = 1;

    private pending: Record<string, { polls: number; apply: () => void }> = {};

    private failures: Record<string, Failure[]> = {};

    /** client token => instance id */
    private tokens: Record<string, string> = {};

    private next = 1;

    static install(strict = true): FakeAws {
        const fake = new FakeAws();
        if (strict) {
            Http.preventStrayRequests();
        }
        Http.fake({ '*.amazonaws.com*': (request: Request) => fake.handle(request) });

        return fake;
    }

    static instanceId(n: number): string {
        return 'i-0fa' + hex14(n);
    }

    instance(region: string, id: string, name: string, ipv4: string | null, overrides: Params = {}): this {
        const n = this.next++;
        const volume = 'vol-0fa' + hex14(n);
        bucket(this.volumes, region, () => ({}))[volume] = intval(overrides.disk ?? 30);
        const rest: Params = { ...overrides };
        delete rest.disk;
        const type = strval(rest.instanceType ?? 't3.small');
        bucket(this.instances, region, () => ({}))[id] = {
            instanceId: id,
            imageId: 'ami-0fake00000000ubunt',
            instanceState: { code: 16, name: 'running' },
            privateDnsName: 'ip-172-31-0-' + n + '.internal',
            dnsName: '',
            instanceType: type,
            launchTime: '2026-11-01T10:00:00.000Z',
            placement: { availabilityZone: region + 'a', tenancy: 'default' },
            privateIpAddress: '172.31.0.' + n,
            ipAddress: ipv4,
            architecture: TYPES[type]?.[2] ?? 'x86_64',
            rootDeviceType: 'ebs',
            rootDeviceName: '/dev/sda1',
            blockDeviceMapping: [{ deviceName: '/dev/sda1', ebs: { volumeId: volume, status: 'attached', deleteOnTermination: true } }],
            tagSet: [{ key: 'Name', value: name }],
            networkInterfaceSet: [{ networkInterfaceId: 'eni-0fa' + hex14(n), attachment: { deviceIndex: 0, attachTime: '2026-10-01T09:00:00.000Z', status: 'attached' }, ipv6AddressesSet: [] }],
            cpuOptions: { coreCount: 1, threadsPerCore: 2 },
            ...rest,
        };

        return this;
    }

    /** region => arn => load balancer */
    loadBalancers: Record<string, Record<string, Json>> = {};

    /** region => arn => target group */
    targetGroups: Record<string, Record<string, Json>> = {};

    /** region => arn => listener */
    listeners: Record<string, Record<string, Json>> = {};

    /** target group arn => registered targets */
    registeredTargets: Record<string, { Id: string; Port: number }[]> = {};

    private elbMade = 0;

    /** ELB actions to fail, and how many more times */
    failElb: Record<string, number> = {};

    elasticIp(region: string, ip: string, instanceId: string | null): this {
        const list = bucket(this.addresses, region, () => []);
        list.push({ publicIp: ip, allocationId: 'eipalloc-0fa' + list.length, domain: 'vpc', instanceId });

        return this;
    }

    keyPair(region: string, name: string, publicKey: string): this {
        const fingerprint = 'SHA256:' + createHash('sha256').update(publicKey, 'utf8').digest('base64').slice(0, 43);
        bucket(this.keyPairs, region, () => []).push({ keyName: name, keyFingerprint: fingerprint, publicKey });

        return this;
    }

    failNext(action: string, status: number, code: string, message = 'Something went wrong.'): this {
        bucket(this.failures, action, () => []).push({ status, code, message });

        return this;
    }

    /** "region Action" for each call, or just the actions of one service */
    called(service: string | null = null): string[] {
        return this.calls.filter((call) => service === null || call.service === service).map((call) => call.region + ' ' + call.action);
    }

    /** the last call's parameters */
    paramsOf(action: string): Params | null {
        for (const call of [...this.calls].reverse()) {
            if (call.action === action) {
                return call.params;
            }
        }

        return null;
    }

    handle(request: Request): FakeResponse {
        const host = parseUri(request.url()).host;
        let service: string;
        let region: string;
        let m: RegExpExecArray | null;
        if ((m = /^api\.pricing\.([a-z0-9-]+)\.amazonaws\.com$/.exec(host)) !== null) {
            [service, region] = ['pricing', m[1]];
        } else if ((m = /^(ec2|sts|ssm|elasticloadbalancing)\.([a-z0-9-]+)\.amazonaws\.com$/.exec(host)) !== null) {
            [service, region] = [m[1], m[2]];
        } else {
            return Http.response('Unknown host', 404);
        }
        const json = service === 'ssm' || service === 'pricing';
        const body = request.body();
        let params: Params;
        let action: string;
        if (json) {
            let decoded: Json = null;
            try {
                decoded = JSON.parse(body);
            } catch {
                decoded = null;
            }
            params = toArray(decoded);
            params = isEmptyArray(params) ? [] : params;
            const target = request.header('X-Amz-Target')[0] ?? '';
            const dot = target.indexOf('.');
            action = target.slice((dot === -1 ? 0 : dot) + 1);
        } else {
            params = FakeAws.form(body);
            params = isEmptyArray(params) ? [] : params;
            action = strval(params.Action ?? '');
        }
        const authorization = request.header('Authorization')[0] ?? '';
        this.calls.push({ service, region, action, params, authorization });

        const refused = this.checkSignature(request, service, region, json);
        if (refused !== null) {
            return refused;
        }
        if ((this.failures[action] ?? []).length > 0) {
            const failure = this.failures[action].shift() as Failure;

            return this.error(service, failure.status, failure.code, failure.message);
        }

        switch (service) {
            case 'sts':
                return this.sts(action);
            case 'ssm':
                return this.ssm(region, action, params);
            case 'pricing':
                return this.pricing(action, params);
            case 'elasticloadbalancing':
                return this.elb(region, action, params);
            default:
                return this.ec2(region, action, params);
        }
    }

    /** The request's SigV4 Authorization header, checked like AWS checks it. */
    private checkSignature(request: Request, service: string, region: string, json: boolean): FakeResponse | null {
        const authorization = request.header('Authorization')[0] ?? '';
        const date = request.header('X-Amz-Date')[0] ?? '';
        const m = /^AWS4-HMAC-SHA256 Credential=([A-Z0-9]+)\/(\d{8})\/([a-z0-9-]+)\/([a-z0-9]+)\/aws4_request, SignedHeaders=([a-z0-9;-]+), Signature=([0-9a-f]{64})$/.exec(authorization);
        if (m === null || !/^\d{8}T\d{6}Z$/.test(date)) {
            return this.error(service, 400, 'IncompleteSignature', 'Authorization header requires a Credential, SignedHeaders and Signature.');
        }
        const [, keyId, day, scopeRegion, scopeService, signed] = m;
        const signedHeaders = signed.split(';');
        if (
            day !== date.slice(0, 8) ||
            scopeRegion !== region ||
            scopeService !== service ||
            !signedHeaders.includes('host') ||
            !signedHeaders.includes('x-amz-date') ||
            !signedHeaders.includes('content-type') ||
            (json && !signedHeaders.includes('x-amz-target'))
        ) {
            return this.error(service, 403, 'SignatureDoesNotMatch', 'Credential should be scoped to a valid region and service, and sign host, x-amz-date and content-type.');
        }
        if (keyId !== FakeAws.KEY_ID) {
            switch (service) {
                case 'ec2':
                    return this.error(service, 401, 'AuthFailure', 'AWS was not able to validate the provided access credentials');
                case 'sts':
                    return this.error(service, 403, 'InvalidClientTokenId', 'The security token included in the request is invalid.');
                default:
                    return this.error(service, 400, 'UnrecognizedClientException', 'The security token included in the request is invalid.');
            }
        }
        const headers: Record<string, string[]> = {};
        for (const name of signedHeaders) {
            headers[name] = request.getHeader(name);
        }
        const at = new Date(
            Date.UTC(Number(date.slice(0, 4)), Number(date.slice(4, 6)) - 1, Number(date.slice(6, 8)), Number(date.slice(9, 11)), Number(date.slice(11, 13)), Number(date.slice(13, 15))),
        );
        const uri = parseUri(request.url());
        const expected = new AwsSigner(FakeAws.KEY_ID, FakeAws.SECRET).authorization(request.method(), uri.path, uri.query, headers, request.bytes(), region, service, at);
        if (expected !== authorization) {
            return this.error(
                service,
                403,
                'SignatureDoesNotMatch',
                'The request signature we calculated does not match the signature you provided. Check your AWS Secret Access Key and signing method.',
            );
        }

        return null;
    }

    private sts(action: string): FakeResponse {
        if (action !== 'GetCallerIdentity') {
            return this.error('sts', 400, 'InvalidAction', 'Could not find operation ' + action);
        }

        return Http.response(
            FakeAws.xml(
                'GetCallerIdentityResponse',
                {
                    GetCallerIdentityResult: { Arn: FakeAws.ARN, UserId: 'AIDAFAKEUSERFORTESTS', Account: FakeAws.ACCOUNT },
                    ResponseMetadata: { RequestId: 'fake-request' },
                },
                'https://sts.amazonaws.com/doc/2011-06-15/',
            ),
            200,
            { 'Content-Type': 'text/xml' },
        );
    }

    private ssm(region: string, action: string, params: Params): FakeResponse {
        const name = strval(params.Name ?? '');
        const m = /^\/aws\/service\/canonical\/ubuntu\/server\/24\.04\/stable\/current\/(amd64|arm64)\/hvm\/ebs-gp3\/ami-id$/.exec(name);
        if (action !== 'GetParameter' || m === null) {
            return this.error('ssm', 400, 'ParameterNotFound', 'Parameter ' + name + ' not found.');
        }

        return Http.response({ Parameter: { Name: name, Type: 'String', Value: FakeAws.ami(region, m[1]), Version: 7, DataType: 'aws:ec2:image' } });
    }

    private pricing(action: string, params: Params): FakeResponse {
        if (!this.pricingAllowed) {
            return this.error('pricing', 400, 'AccessDeniedException', 'User: ' + FakeAws.ARN + ' is not authorized to perform: pricing:GetProducts');
        }
        const filters: Record<string, [string, string]> = {};
        for (const filter of Object.values(toArray(params.Filters ?? []) as Params)) {
            filters[strval(filter?.Field ?? '')] = [strval(filter?.Type ?? ''), strval(filter?.Value ?? '')];
        }
        if (
            action !== 'GetProducts' ||
            (params.ServiceCode ?? null) !== 'AmazonEC2' ||
            !sameList(filters.operatingSystem, ['TERM_MATCH', 'Linux']) ||
            (filters.instanceType?.[0] ?? null) !== 'ANY_OF'
        ) {
            return this.error('pricing', 400, 'InvalidParameterException', 'Unexpected filters.');
        }
        const region = filters.regionCode?.[1] ?? '';
        const list: string[] = [];
        for (const type of filters.instanceType[1].split(',')) {
            if (has(this.prices, type)) {
                const sku = md5(region + type).slice(0, 16).toUpperCase();
                list.push(
                    phpJsonEncode({
                        product: {
                            productFamily: 'Compute Instance',
                            sku,
                            attributes: { instanceType: type, regionCode: region, operatingSystem: 'Linux', tenancy: 'Shared', preInstalledSw: 'NA', capacitystatus: 'Used', operation: 'RunInstances' },
                        },
                        serviceCode: 'AmazonEC2',
                        terms: {
                            OnDemand: {
                                [sku + '.JRTCKXETXF']: {
                                    priceDimensions: {
                                        [sku + '.JRTCKXETXF.6YS6EN2CT7']: {
                                            unit: 'Hrs',
                                            pricePerUnit: { USD: this.prices[type].toFixed(10) },
                                            description: '$' + strval(this.prices[type]) + ' per On Demand Linux ' + type + ' Instance Hour',
                                        },
                                    },
                                    sku,
                                    offerTermCode: 'JRTCKXETXF',
                                },
                            },
                            Reserved: {
                                [sku + '.4NA7Y494T4']: {
                                    priceDimensions: { [sku + '.4NA7Y494T4.6YS6EN2CT7']: { unit: 'Hrs', pricePerUnit: { USD: '0.0100000000' } } },
                                    termAttributes: { LeaseContractLength: '1yr' },
                                },
                            },
                        },
                    }),
                );
            }
        }

        return Http.response({ FormatVersion: 'aws_v1', PriceList: list });
    }

    private ec2(region: string, action: string, params: Params): FakeResponse {
        if (!this.regions.includes(region) && action !== 'DescribeRegions') {
            return this.error('ec2', 401, 'OptInRequired', 'You are not subscribed to this service. Please go to http://aws.amazon.com to subscribe.');
        }
        if ((params.Version ?? null) !== '2016-11-15') {
            return this.error('ec2', 400, 'InvalidParameterValue', 'Bad version.');
        }
        const filters = FakeAws.filtersOf(params);

        switch (action) {
            case 'DescribeRegions':
                return this.ok(action, { regionInfo: this.regions.map((r) => ({ regionName: r, regionEndpoint: 'ec2.' + r + '.amazonaws.com', optInStatus: 'opt-in-not-required' })) });
            case 'DescribeInstances':
                return this.describeInstances(region, params, filters);
            case 'DescribeInstanceTypes':
                return this.describeTypes(params, filters);
            case 'DescribeInstanceTypeOfferings':
                return this.offerings(region, params, filters);
            case 'DescribeVolumes':
                return this.ok(action, {
                    volumeSet: FakeAws.listOf(params, 'VolumeId')
                        .filter((id) => has(this.volumes[region], id))
                        .map((id) => ({ volumeId: id, size: this.volumes[region]?.[id] ?? 8, volumeType: 'gp3', status: 'in-use' })),
                });
            case 'DescribeAddresses':
                return this.ok(action, { addressesSet: (this.addresses[region] ?? []).filter((a) => !has(filters, 'instance-id') || filters['instance-id'].includes(a.instanceId)) });
            case 'DescribeKeyPairs':
                return this.ok(action, {
                    keySet: (this.keyPairs[region] ?? []).map((k) => ({
                        keyPairId: 'key-0' + md5(k.keyName).slice(0, 16),
                        keyName: k.keyName,
                        keyFingerprint: k.keyFingerprint,
                        keyType: 'ed25519',
                        ...((params.IncludePublicKey ?? null) === 'true' ? { publicKey: k.publicKey } : {}),
                    })),
                });
            case 'DescribeImages':
                return this.ok(action, {
                    imagesSet: FakeAws.listOf(params, 'ImageId').map((ami) => ({ imageId: ami, rootDeviceName: '/dev/sda1', rootDeviceType: 'ebs', architecture: ami.includes('arm') ? 'arm64' : 'x86_64' })),
                });
            case 'DescribeVpcs':
                return this.ok(action, {
                    vpcSet: this.defaultVpc && sameList(filters['is-default'], ['true']) ? [{ vpcId: FakeAws.vpc(region), isDefault: true, cidrBlock: '172.31.0.0/16' }] : [],
                });
            case 'DescribeSubnets':
                return this.ok(action, {
                    subnetSet: sameList(filters['vpc-id'], [FakeAws.vpc(region)])
                        ? [region + 'b', region + 'a'].map((zone) => ({ subnetId: 'subnet-' + zone, availabilityZone: zone, state: 'available', defaultForAz: true, vpcId: FakeAws.vpc(region) }))
                        : [],
                });
            case 'DescribeSecurityGroups':
                return this.ok(action, {
                    securityGroupInfo: (this.securityGroups[region] ?? []).filter(
                        (g) => (!has(filters, 'group-name') || filters['group-name'].includes(g.groupName)) && (!has(filters, 'vpc-id') || filters['vpc-id'].includes(g.vpcId)),
                    ),
                });
            case 'CreateSecurityGroup':
                return this.createGroup(region, params);
            case 'AuthorizeSecurityGroupIngress':
                return this.authorizeIngress(region, params);
            case 'RunInstances':
                return this.run(region, params);
            case 'StopInstances':
            case 'StartInstances':
            case 'RebootInstances':
            case 'TerminateInstances':
                return this.power(region, action, params);
            case 'ModifyInstanceAttribute':
                return this.modify(region, params);
            case 'DescribeSnapshots':
                return this.ok(action, {
                    snapshotSet: Object.values(this.snapshots[region] ?? {}).filter(
                        (s) => sameList(FakeAws.listOf(params, 'Owner'), ['self']) && (!has(filters, 'volume-id') || filters['volume-id'].includes(s.volumeId)),
                    ),
                });
            case 'CreateSnapshot':
                return this.createSnapshot(region, params);
            case 'DeleteSnapshot':
                return this.deleteSnapshot(region, params);
            default:
                return this.error('ec2', 400, 'InvalidAction', 'The action ' + action + ' is not valid for this web service.');
        }
    }

    private describeInstances(region: string, params: Params, filters: Record<string, string[]>): FakeResponse {
        const ids = FakeAws.listOf(params, 'InstanceId');
        for (const id of ids) {
            if (!has(this.instances[region], id)) {
                return this.error('ec2', 400, 'InvalidInstanceID.NotFound', `The instance ID '${id}' does not exist`);
            }
        }
        const found: Json[] = [];
        for (const id of Object.keys(this.instances[region] ?? {})) {
            const instance = this.read(region, id);
            if ((ids.length === 0 || ids.includes(id)) && (!has(filters, 'instance-state-name') || filters['instance-state-name'].includes(instance.instanceState.name))) {
                found.push({ reservationId: 'r-' + id.slice(2), ownerId: FakeAws.ACCOUNT, groupSet: [], instancesSet: [instance] });
            }
        }
        const [page, next] = FakeAws.page(found, params);

        return this.ok('DescribeInstances', { reservationSet: page, ...(next === null ? {} : { nextToken: next }) });
    }

    private describeTypes(params: Params, filters: Record<string, string[]>): FakeResponse {
        const names = FakeAws.listOf(params, 'InstanceType');
        const rows: Json[] = [];
        for (const [name, [vcpus, mib, arch, burst]] of Object.entries(TYPES)) {
            if (names.length > 0 && !names.includes(name)) {
                continue;
            }
            if (has(filters, 'instance-type') && !FakeAws.matchesAny(name, filters['instance-type'])) {
                continue;
            }
            rows.push({
                instanceType: name,
                currentGeneration: name !== 't2.micro',
                freeTierEligible: name === 't3.micro',
                bareMetal: false,
                supportedUsageClasses: ['on-demand', 'spot'],
                supportedRootDeviceTypes: ['ebs'],
                hypervisor: 'nitro',
                processorInfo: { supportedArchitectures: [arch], sustainedClockSpeedInGhz: 3.1 },
                vCpuInfo: { defaultVCpus: vcpus, defaultCores: Math.max(1, Math.trunc(vcpus / 2)), defaultThreadsPerCore: 2 },
                memoryInfo: { sizeInMiB: mib },
                instanceStorageSupported: false,
                burstablePerformanceSupported: burst,
            });
        }
        const [page, next] = FakeAws.page(rows, params);

        return this.ok('DescribeInstanceTypes', { instanceTypeSet: page, ...(next === null ? {} : { nextToken: next }) });
    }

    private offerings(region: string, params: Params, filters: Record<string, string[]>): FakeResponse {
        if ((params.LocationType ?? null) !== 'availability-zone') {
            return this.error('ec2', 400, 'InvalidParameterValue', 'Only zones here.');
        }
        const rows: Json[] = [];
        for (const zone of [region + 'a', region + 'b']) {
            if (has(filters, 'location') && !filters.location.includes(zone)) {
                continue;
            }
            for (const name of Object.keys(TYPES)) {
                if ((!has(filters, 'instance-type') || FakeAws.matchesAny(name, filters['instance-type'])) && !(this.notInZone[zone] ?? []).includes(name)) {
                    rows.push({ instanceType: name, locationType: 'availability-zone', location: zone });
                }
            }
        }

        return this.ok('DescribeInstanceTypeOfferings', { instanceTypeOfferingSet: rows });
    }

    private createGroup(region: string, params: Params): FakeResponse {
        for (const group of this.securityGroups[region] ?? []) {
            if (group.groupName === (params.GroupName ?? null) && group.vpcId === (params.VpcId ?? null)) {
                return this.error('ec2', 400, 'InvalidGroup.Duplicate', `The security group '${group.groupName}' already exists for VPC '${group.vpcId}'`);
            }
        }
        const id = 'sg-0fa' + hex14(this.next++);
        bucket(this.securityGroups, region, () => []).push({
            groupId: id,
            groupName: strval(params.GroupName ?? ''),
            groupDescription: strval(params.GroupDescription ?? ''),
            vpcId: strval(params.VpcId ?? ''),
            ownerId: FakeAws.ACCOUNT,
            ipPermissions: [],
            ipPermissionsEgress: [{ ipProtocol: '-1', ipRanges: [{ cidrIp: '0.0.0.0/0' }] }],
        });

        return this.ok('CreateSecurityGroup', { return: true, groupId: id });
    }

    private authorizeIngress(region: string, params: Params): FakeResponse {
        for (const group of this.securityGroups[region] ?? []) {
            if (group.groupId === (params.GroupId ?? null)) {
                for (let n = 1; has(params, `IpPermissions.${n}.IpProtocol`); n++) {
                    group.ipPermissions.push({
                        ipProtocol: params[`IpPermissions.${n}.IpProtocol`],
                        fromPort: intval(params[`IpPermissions.${n}.FromPort`]),
                        toPort: intval(params[`IpPermissions.${n}.ToPort`]),
                        ipRanges: [{ cidrIp: params[`IpPermissions.${n}.IpRanges.1.CidrIp`] ?? null }],
                        ipv6Ranges: [{ cidrIpv6: params[`IpPermissions.${n}.Ipv6Ranges.1.CidrIpv6`] ?? null }],
                    });
                }

                return this.ok('AuthorizeSecurityGroupIngress', { return: true });
            }
        }

        return this.error('ec2', 400, 'InvalidGroup.NotFound', 'The security group does not exist');
    }

    private run(region: string, params: Params): FakeResponse {
        const token = strval(params.ClientToken ?? '');
        if (token !== '' && has(this.tokens, token)) {
            return this.ok('RunInstances', { instancesSet: [this.instances[region][this.tokens[token]]] });
        }
        const type = strval(params.InstanceType ?? '');
        const decoded = base64DecodeStrict(strval(params.UserData ?? ''));
        const userData = decoded === false ? false : decoded.toString('utf8');
        const key: string | null = params.KeyName ?? null;
        const subnet = strval(params['NetworkInterface.1.SubnetId'] ?? '');
        const groups = FakeAws.listOf(params, 'NetworkInterface.1.SecurityGroupId');
        const knownGroups = (this.securityGroups[region] ?? []).map((g) => g.groupId);
        const zone = subnet.slice('subnet-'.length);
        let problem: [string, string] | null = null;
        if (!has(TYPES, type)) {
            problem = ['InvalidParameterValue', `Invalid value '${type}' for InstanceType.`];
        } else if (![FakeAws.ami(region, 'amd64'), FakeAws.ami(region, 'arm64')].includes(strval(params.ImageId ?? ''))) {
            problem = ['InvalidAMIID.NotFound', 'The image id does not exist'];
        } else if (strval(params.ImageId).includes('arm') !== (TYPES[type][2] === 'arm64')) {
            problem = ['InvalidParameterValue', "The architecture of the image doesn't match the instance type."];
        } else if (userData === false || userData === '') {
            problem = ['InvalidParameterValue', 'Invalid BASE64 encoding of user data.'];
        } else if (key !== null && !(this.keyPairs[region] ?? []).map((k) => k.keyName).includes(key)) {
            problem = ['InvalidKeyPair.NotFound', `The key pair '${key}' does not exist`];
        } else if (!zone.startsWith(region)) {
            problem = ['InvalidSubnetID.NotFound', `The subnet ID '${subnet}' does not exist`];
        } else if ((this.notInZone[zone] ?? []).includes(type)) {
            problem = ['Unsupported', `Your requested instance type (${type}) is not supported in your requested Availability Zone (${zone}).`];
        } else if (groups.length === 0 || groups.some((g) => !knownGroups.includes(g))) {
            problem = ['InvalidGroup.NotFound', 'The security group does not exist'];
        } else if ((params.MinCount ?? null) !== '1' || (params.MaxCount ?? null) !== '1') {
            problem = ['InvalidParameterValue', 'MinCount and MaxCount must be 1 here.'];
        }
        if (problem !== null) {
            return this.error('ec2', 400, problem[0], problem[1]);
        }
        const n = this.next;
        const id = FakeAws.instanceId(900 + n);
        const tags: { key: Json; value: Json }[] = [];
        for (let t = 1; has(params, `TagSpecification.1.Tag.${t}.Key`); t++) {
            tags.push({ key: params[`TagSpecification.1.Tag.${t}.Key`], value: params[`TagSpecification.1.Tag.${t}.Value`] ?? '' });
        }
        this.instance(region, id, '', null, {
            instanceType: type,
            imageId: params.ImageId,
            instanceState: { code: 0, name: 'pending' },
            keyName: key,
            placement: { availabilityZone: zone, tenancy: 'default' },
            tagSet: tags,
            launchTime: '2026-11-27T10:00:00.000Z',
            disk: intval(params['BlockDeviceMapping.1.Ebs.VolumeSize'] ?? 8),
        });
        this.instances[region][id].userData = userData;
        this.tokens[token] = id;
        this.later(region, id, () => {
            this.instances[region][id].instanceState = { code: 16, name: 'running' };
            this.instances[region][id].ipAddress = '203.0.113.' + (100 + n);
        });
        const made = { ...this.instances[region][id] };
        delete made.userData;

        return this.ok('RunInstances', { reservationId: 'r-0fa' + n, ownerId: FakeAws.ACCOUNT, instancesSet: [made] });
    }

    private power(region: string, action: string, params: Params): FakeResponse {
        const ids = FakeAws.listOf(params, 'InstanceId');
        for (const id of ids) {
            if (!has(this.instances[region], id)) {
                return this.error('ec2', 400, 'InvalidInstanceID.NotFound', `The instance ID '${id}' does not exist`);
            }
            const state: string = this.instances[region][id].instanceState.name;
            let wrong: boolean;
            switch (action) {
                case 'StartInstances':
                    wrong = state !== 'stopped';
                    break;
                case 'RebootInstances':
                    wrong = state !== 'running';
                    break;
                case 'StopInstances':
                    wrong = !['running', 'pending', 'stopping', 'stopped'].includes(state);
                    break;
                default:
                    wrong = false;
            }
            if (wrong) {
                return this.error('ec2', 400, 'IncorrectInstanceState', `The instance '${id}' is not in a state from which it can be ` + action.replace(/Instances/g, '').toLowerCase() + 'ped.');
            }
        }
        const changes: Json[] = [];
        for (const id of ids) {
            const fixed = (this.addresses[region] ?? []).map((a) => a.publicIp).includes(this.instances[region][id].ipAddress ?? null);
            let now: string;
            let then: string;
            switch (action) {
                case 'StopInstances':
                    [now, then] = ['stopping', 'stopped'];
                    break;
                case 'StartInstances':
                    [now, then] = ['pending', 'running'];
                    break;
                case 'TerminateInstances':
                    [now, then] = ['shutting-down', 'terminated'];
                    break;
                default:
                    [now, then] = ['running', 'running'];
            }
            const previous = this.instances[region][id].instanceState.name;
            this.instances[region][id].instanceState = { code: 0, name: now };
            const n = this.next++;
            this.later(region, id, () => {
                this.instances[region][id].instanceState = { code: 80, name: then };
                if (then === 'stopped' && !fixed) {
                    this.instances[region][id].ipAddress = null;
                }
                if (then === 'running' && (this.instances[region][id].ipAddress ?? null) === null) {
                    this.instances[region][id].ipAddress = '198.51.100.' + (100 + n);
                }
            });
            changes.push({ instanceId: id, currentState: { name: now }, previousState: { name: previous } });
        }

        return this.ok(action, action === 'RebootInstances' ? { return: true } : { instancesSet: changes });
    }

    private modify(region: string, params: Params): FakeResponse {
        const id = strval(params.InstanceId ?? '');
        const type = strval(params['InstanceType.Value'] ?? '');
        if (!has(this.instances[region], id)) {
            return this.error('ec2', 400, 'InvalidInstanceID.NotFound', `The instance ID '${id}' does not exist`);
        }
        if (this.instances[region][id].instanceState.name !== 'stopped') {
            return this.error('ec2', 400, 'IncorrectInstanceState', `The instance '${id}' is not in the 'stopped' state.`);
        }
        if (!has(TYPES, type) || TYPES[type][2] !== this.instances[region][id].architecture) {
            return this.error('ec2', 400, 'InvalidParameterValue', `The instance type '${type}' does not support the architecture of this instance.`);
        }
        this.instances[region][id].instanceType = type;

        return this.ok('ModifyInstanceAttribute', { return: true });
    }

    private createSnapshot(region: string, params: Params): FakeResponse {
        const volume = strval(params.VolumeId ?? '');
        if (!has(this.volumes[region], volume)) {
            return this.error('ec2', 400, 'InvalidVolume.NotFound', `The volume '${volume}' does not exist.`);
        }
        const id = 'snap-0fa' + hex14(this.next++);
        const tags: { key: Json; value: Json }[] = [];
        for (let t = 1; has(params, `TagSpecification.1.Tag.${t}.Key`); t++) {
            tags.push({ key: params[`TagSpecification.1.Tag.${t}.Key`], value: params[`TagSpecification.1.Tag.${t}.Value`] ?? '' });
        }
        bucket(this.snapshots, region, () => ({}))[id] = FakeAws.snapshotOf(id, volume, strval(params.Description ?? ''), 'pending', '2026-11-27T10:00:00.000Z', this.volumes[region][volume], tags);

        return this.ok('CreateSnapshot', this.snapshots[region][id]);
    }

    private deleteSnapshot(region: string, params: Params): FakeResponse {
        const id = strval(params.SnapshotId ?? '');
        if (!has(this.snapshots[region], id)) {
            return this.error('ec2', 400, 'InvalidSnapshot.NotFound', `The snapshot '${id}' does not exist.`);
        }
        delete this.snapshots[region][id];

        return this.ok('DeleteSnapshot', { return: true });
    }

    static snapshotOf(
        id: string,
        volume: string,
        description: string,
        status = 'completed',
        started = '2026-11-20T09:00:00.000Z',
        size = 30,
        tags: Record<string, string>[] = [],
    ): Params {
        return {
            snapshotId: id,
            volumeId: volume,
            status,
            startTime: started,
            progress: status === 'completed' ? '100%' : '0%',
            ownerId: FakeAws.ACCOUNT,
            volumeSize: size,
            description,
            encrypted: false,
            tagSet: tags,
        };
    }

    /** The root volume of an instance in the fake. */
    volumeOf(region: string, id: string): string {
        return strval(this.instances[region][id].blockDeviceMapping[0].ebs.volumeId);
    }

    static ami(region: string, arch: string): string {
        return 'ami-0' + md5(region).slice(0, 8) + (arch === 'arm64' ? 'arm' : 'x86') + '0001';
    }

    private static vpc(region: string): string {
        return 'vpc-0' + md5(region).slice(0, 12);
    }

    private read(region: string, id: string): Json {
        const key = region + '/' + id;
        if (has(this.pending, key) && this.pending[key].polls-- <= 0) {
            const apply = this.pending[key].apply;
            delete this.pending[key];
            apply();
        }
        const instance = { ...this.instances[region][id] };
        delete instance.userData;

        return instance;
    }

    private later(region: string, id: string, apply: () => void): void {
        this.pending[region + '/' + id] = { polls: this.settlePolls, apply };
    }

    private ok(action: string, data: Params): FakeResponse {
        return Http.response(FakeAws.xml(action + 'Response', { requestId: 'fake-' + action, ...data }, EC2_NS), 200, { 'Content-Type': 'text/xml;charset=UTF-8' });
    }

    private error(service: string, status: number, code: string, message: string): FakeResponse {
        switch (service) {
            case 'ec2':
                return Http.response(FakeAws.xml('Response', { Errors: { Error: { Code: code, Message: message } }, RequestID: 'fake-error' }), status, { 'Content-Type': 'text/xml;charset=UTF-8' });
            case 'sts':
                return Http.response(
                    FakeAws.xml('ErrorResponse', { Error: { Type: 'Sender', Code: code, Message: message }, RequestId: 'fake-error' }, 'https://sts.amazonaws.com/doc/2011-06-15/'),
                    status,
                    { 'Content-Type': 'text/xml' },
                );
            default:
                return Http.response({ __type: code, message }, status, { 'Content-Type': 'application/x-amz-json-1.1', 'x-amzn-ErrorType': code + ':' });
        }
    }

    private static page<T>(rows: T[], params: Params): [T[], string | null] {
        const size = has(params, 'MaxResults') ? Math.max(1, intval(params.MaxResults)) : rows.length + 1;
        const offset = has(params, 'NextToken') ? intval(Buffer.from(strval(params.NextToken), 'base64').toString('utf8')) : 0;

        return [arraySlice(rows, offset, size), offset + size < rows.length ? Buffer.from(String(offset + size), 'utf8').toString('base64') : null];
    }

    /** a form body, keeping AWS's dotted names as they are */
    private static form(body: string): Record<string, string> {
        const params: Record<string, string> = {};
        for (const pair of body.split('&')) {
            if (pair !== '') {
                const eq = pair.indexOf('=');
                const [key, value] = eq === -1 ? [pair, ''] : [pair.slice(0, eq), pair.slice(eq + 1)];
                params[rawurldecode(key)] = rawurldecode(value);
            }
        }

        return params;
    }

    private static listOf(params: Params, name: string): string[] {
        const values: string[] = [];
        for (let n = 1; has(params, `${name}.${n}`); n++) {
            values.push(strval(params[`${name}.${n}`]));
        }

        return values;
    }

    private static filtersOf(params: Params): Record<string, string[]> {
        const filters: Record<string, string[]> = {};
        for (let n = 1; has(params, `Filter.${n}.Name`); n++) {
            filters[strval(params[`Filter.${n}.Name`])] = FakeAws.listOf(params, `Filter.${n}.Value`);
        }

        return filters;
    }

    private static matchesAny(name: string, patterns: string[]): boolean {
        return patterns.some((pattern) => fnmatch(pattern, name));
    }

    private static xml(root: string, data: Params, namespace: string | null = null): string {
        return '<?xml version="1.0" encoding="UTF-8"?>' + '\n' + '<' + root + (namespace === null ? '' : ' xmlns="' + namespace + '"') + '>' + FakeAws.children(data) + '</' + root + '>';
    }

    private static children(data: Params): string {
        let out = '';
        const entries: [string | number, Json][] = Array.isArray(data) ? data.map((v, i) => [i, v]) : Object.entries(data);
        for (const [key, value] of entries) {
            if (value === null || value === undefined) {
                continue;
            }
            const name = typeof key === 'number' || /^(0|-?[1-9]\d*)$/.test(key) ? 'item' : key;
            const content = value !== null && typeof value === 'object' ? FakeAws.children(value) : xmlEscape(typeof value === 'boolean' ? (value ? 'true' : 'false') : strval(value));
            out += '<' + name + '>' + content + '</' + name + '>';
        }

        return out;
    }

    private elb(region: string, action: string, params: Params): FakeResponse {
        const ns = 'http://elasticloadbalancing.amazonaws.com/doc/2015-12-01/';
        const xmlHeaders = { 'Content-Type': 'text/xml' };
        const loadBalancers = bucket(this.loadBalancers, region, () => ({}));
        const targetGroups = bucket(this.targetGroups, region, () => ({}));
        const listeners = bucket(this.listeners, region, () => ({}));
        if ((this.failElb[action] ?? 0) > 0) {
            this.failElb[action]--;

            return this.error('elasticloadbalancing', 400, 'ValidationError', 'Simulated failure of ' + action);
        }
        const without = (arn: string, id: string, port: number) => (this.registeredTargets[arn] ?? []).filter((t) => t.Id !== id || t.Port !== port);
        // The PHP fixture builds ARNs inside a double-quoted string, so `'.self::ACCOUNT.'` is literal text in them; kept as it is.
        const account = "'.self::ACCOUNT.'";

        if (action === 'CreateTargetGroup') {
            const name = strval(params.Name ?? 'serveros-tg');
            const arn = `arn:aws:elasticloadbalancing:${region}:${account}:targetgroup/${name}/` + md5(name + ++this.elbMade).slice(0, 16);
            targetGroups[arn] = { TargetGroupArn: arn, TargetGroupName: name, TargetType: strval(params.TargetType ?? 'ip'), HealthCheckPath: strval(params.HealthCheckPath ?? '') };
            this.registeredTargets[arn] = [];

            return Http.response(FakeAws.xml('CreateTargetGroupResponse', { CreateTargetGroupResult: { TargetGroups: { member: targetGroups[arn] } } }, ns), 200, xmlHeaders);
        }

        if (action === 'RegisterTargets') {
            const arn = strval(params.TargetGroupArn ?? '');
            if (!Object.hasOwn(targetGroups, arn)) {
                return this.error('elasticloadbalancing', 400, 'TargetGroupNotFound', 'Target group not found');
            }
            for (let i = 1; has(params, `Targets.member.${i}.Id`); i++) {
                const id = strval(params[`Targets.member.${i}.Id`]);
                const port = intval(params[`Targets.member.${i}.Port`] ?? 80);
                this.registeredTargets[arn] = [...without(arn, id, port), { Id: id, Port: port }];
            }

            return Http.response(FakeAws.xml('RegisterTargetsResponse', { RegisterTargetsResult: [] }, ns), 200, xmlHeaders);
        }

        if (action === 'ModifyTargetGroup') {
            const arn = strval(params.TargetGroupArn ?? '');
            if (!Object.hasOwn(targetGroups, arn)) {
                return this.error('elasticloadbalancing', 400, 'TargetGroupNotFound', 'Target group not found');
            }
            targetGroups[arn].HealthCheckPath = strval(params.HealthCheckPath ?? targetGroups[arn].HealthCheckPath);

            return Http.response(FakeAws.xml('ModifyTargetGroupResponse', { ModifyTargetGroupResult: { TargetGroups: { member: targetGroups[arn] } } }, ns), 200, xmlHeaders);
        }

        if (action === 'DeregisterTargets') {
            const arn = strval(params.TargetGroupArn ?? '');
            for (let i = 1; has(params, `Targets.member.${i}.Id`); i++) {
                this.registeredTargets[arn] = without(arn, strval(params[`Targets.member.${i}.Id`]), intval(params[`Targets.member.${i}.Port`] ?? 80));
            }

            return Http.response(FakeAws.xml('DeregisterTargetsResponse', { DeregisterTargetsResult: [] }, ns), 200, xmlHeaders);
        }

        if (action === 'DescribeTargetHealth') {
            const arn = strval(params.TargetGroupArn ?? '');
            if (!Object.hasOwn(targetGroups, arn)) {
                return this.error('elasticloadbalancing', 400, 'TargetGroupNotFound', 'Target group not found');
            }
            let xml = '<?xml version="1.0" encoding="UTF-8"?><DescribeTargetHealthResponse xmlns="' + ns + '"><DescribeTargetHealthResult><TargetHealthDescriptions>';
            for (const t of this.registeredTargets[arn] ?? []) {
                xml += '<member><Target><Id>' + xmlEscape(t.Id) + '</Id><Port>' + t.Port + '</Port></Target><TargetHealth><State>healthy</State></TargetHealth></member>';
            }
            xml += '</TargetHealthDescriptions></DescribeTargetHealthResult></DescribeTargetHealthResponse>';

            return Http.response(xml, 200, xmlHeaders);
        }

        if (action === 'CreateLoadBalancer') {
            const name = strval(params.Name ?? 'serveros-lb');
            const arn = `arn:aws:elasticloadbalancing:${region}:${account}:loadbalancer/app/${name}/` + md5(name + ++this.elbMade).slice(0, 16);
            const dns = `${name}-123456.${region}.elb.amazonaws.com`;
            loadBalancers[arn] = { LoadBalancerArn: arn, LoadBalancerName: name, DNSName: dns, Type: strval(params.Type ?? 'application') };

            return Http.response(FakeAws.xml('CreateLoadBalancerResponse', { CreateLoadBalancerResult: { LoadBalancers: { member: loadBalancers[arn] } } }, ns), 200, xmlHeaders);
        }

        if (action === 'DescribeLoadBalancers') {
            const arn = strval(params['LoadBalancerArns.member.1'] ?? '');
            if (arn !== '' && !Object.hasOwn(loadBalancers, arn)) {
                return this.error('elasticloadbalancing', 400, 'LoadBalancerNotFound', 'Load balancer not found');
            }
            const items = arn !== '' ? [loadBalancers[arn]] : Object.values(loadBalancers);
            let xml = '<?xml version="1.0" encoding="UTF-8"?><DescribeLoadBalancersResponse xmlns="' + ns + '"><DescribeLoadBalancersResult><LoadBalancers>';
            for (const lb of items) {
                xml += '<member>' + FakeAws.children(lb) + '</member>';
            }
            xml += '</LoadBalancers></DescribeLoadBalancersResult></DescribeLoadBalancersResponse>';

            return Http.response(xml, 200, xmlHeaders);
        }

        if (action === 'CreateListener') {
            const lbArn = strval(params.LoadBalancerArn ?? '');
            const arn = lbArn.replace(':loadbalancer/', ':listener/') + '/' + md5(lbArn + Object.keys(listeners).length).slice(0, 16);
            listeners[arn] = { ListenerArn: arn, LoadBalancerArn: lbArn };

            return Http.response(FakeAws.xml('CreateListenerResponse', { CreateListenerResult: { Listeners: { member: listeners[arn] } } }, ns), 200, xmlHeaders);
        }

        if (action === 'DeleteListener') {
            delete listeners[strval(params.ListenerArn ?? '')];

            return Http.response(FakeAws.xml('DeleteListenerResponse', { DeleteListenerResult: [] }, ns), 200, xmlHeaders);
        }

        if (action === 'DeleteLoadBalancer') {
            delete loadBalancers[strval(params.LoadBalancerArn ?? '')];

            return Http.response(FakeAws.xml('DeleteLoadBalancerResponse', { DeleteLoadBalancerResult: [] }, ns), 200, xmlHeaders);
        }

        if (action === 'DeleteTargetGroup') {
            const arn = strval(params.TargetGroupArn ?? '');
            delete targetGroups[arn];
            delete this.registeredTargets[arn];

            return Http.response(FakeAws.xml('DeleteTargetGroupResponse', { DeleteTargetGroupResult: [] }, ns), 200, xmlHeaders);
        }

        return this.error('elasticloadbalancing', 400, 'InvalidAction', 'Unknown ELB action ' + action);
    }
}
