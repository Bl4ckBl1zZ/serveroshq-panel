/** tests/Feature/Integrations/AwsServersTest.php */
import { createHash } from 'node:crypto';
import { beforeEach, expect, test } from 'vitest';
import { Plan } from '@/server/enums/Plan';
import { db } from '@/server/db';
import { Http } from '@/server/httpClient';
import { AdvanceIntegrationOperation } from '@/server/jobs/AdvanceIntegrationOperation';
import { app } from '@/server/laravel/container';
import { now } from '@/server/laravel/clock';
import { Activity } from '@/server/models/Activity';
import { DaemonEnrolment } from '@/server/models/DaemonEnrolment';
import { Integration } from '@/server/models/Integration';
import { IntegrationOperation } from '@/server/models/IntegrationOperation';
import { IntegrationServer } from '@/server/models/IntegrationServer';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Queue } from '@/server/queue/QueueManager';
import { ActivityLine } from '@/server/support/Activity/ActivityLine';
import { AwsProvider } from '@/server/support/Integrations/Aws/AwsProvider';
import { IntegrationFailed } from '@/server/support/Integrations/IntegrationFailed';
import { CloudServers } from '@/server/support/Integrations/Servers/CloudServers';
import { ServerOperations } from '@/server/support/Integrations/Servers/ServerOperations';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, type TestResponse } from '@tests/harness';
import { deferredOnly } from './devnet.helpers';
import { FakeAws } from '@tests/Support/FakeAws';

type Row = Record<string, unknown>;

/** Pest's toBe on arrays: same values, same order, same keys. */
function same(actual: unknown, expected: unknown): void {
    expect(JSON.stringify(actual)).toBe(JSON.stringify(expected));
}

beforeEach(() => {
    // Sleep::fake()
    app.instance('sleep', { usleep: () => undefined });
});

const ownerOf = async (workspace: Workspace): Promise<User> => (await workspace.related<User>('owner'))!;

async function awsAccount(workspace: Workspace, region = 'eu-west-2', settings: Row = {}): Promise<Integration> {
    const credentials = { access_key_id: FakeAws.KEY_ID, secret_access_key: FakeAws.SECRET, region };

    return workspace.integrations().create({
        provider: 'aws',
        label: 'AWS ' + FakeAws.ACCOUNT,
        credentials,
        fingerprint: Integration.fingerprintOf('aws', credentials),
        meta: { account: FakeAws.ACCOUNT, arn: FakeAws.ARN, region, servers: 0 },
        settings: Object.keys(settings).length === 0 ? null : settings,
        status: Integration.CONNECTED,
        last_checked_at: now(),
    });
}

async function awsLinkedMachine(): Promise<[Workspace, Machine, Integration, FakeAws, string]> {
    const instance = FakeAws.instanceId(1);
    const aws = FakeAws.install().instance('eu-west-2', instance, 'web-1', '198.51.100.7', { disk: 40 });
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1', ip_address: '198.51.100.7' });
    const integration = await awsAccount(workspace);
    await CloudServers.make().sync(integration);
    aws.calls = [];

    return [workspace, machine, integration, aws, 'eu-west-2_' + instance];
}

function awsUrl(workspace: Workspace, machine: Machine, path: string): string {
    return workspace.url(`/machines/${machine.id}/server${path}`);
}

const actions = async (): Promise<string[]> => Activity.query().orderBy('id').pluck<string>('action');

const cloudServerOf = async (machine: Machine): Promise<IntegrationServer | null> => IntegrationServer.query().where('machine_id', machine.id).first();

async function advanceAll(): Promise<IntegrationOperation> {
    const operation = await IntegrationOperation.query().sole();
    const operations = ServerOperations.make();
    for (let i = 0; i < 10 && (await operation.fresh())!.active(); i++) {
        await operations.advance((await operation.fresh())!);
    }

    return (await operation.fresh())!;
}

const AWS_SIGV4_SHAPE =
    /^AWS4-HMAC-SHA256 Credential=FAKEAWSKEYIDFORTESTS\/\d{8}\/[a-z0-9-]+\/(ec2|sts|ssm|pricing)\/aws4_request, SignedHeaders=(?=[a-z0-9;-]*\bhost\b)(?=[a-z0-9;-]*\bx-amz-date\b)content-type;[a-z0-9;-]+, Signature=[0-9a-f]{64}$/;

async function awsConnect(workspace: Workspace, credentials: Record<string, string> = {}): Promise<TestResponse> {
    return actingAs(await ownerOf(workspace))
        .from(workspace.url('/integrations'))
        .post(workspace.url('/integrations/connect/aws'), {
            credentials: { access_key_id: FakeAws.KEY_ID, secret_access_key: FakeAws.SECRET, region: 'eu-west-2', ...credentials },
        });
}

test('connecting AWS checks the key with STS and EC2, names the account after it and links instances by public IP', async () => {
    FakeAws.install()
        .instance('eu-west-2', FakeAws.instanceId(1), 'web-1', '198.51.100.7', { disk: 40 })
        .instance('eu-west-2', FakeAws.instanceId(2), 'worker', null, { instanceState: { code: 80, name: 'stopped' }, instanceType: 't4g.small' })
        .instance('eu-west-2', FakeAws.instanceId(3), 'gone', '198.51.100.9', { instanceState: { code: 48, name: 'terminated' } })
        .instance('us-east-1', FakeAws.instanceId(4), 'elsewhere', '198.51.100.10')
        .elasticIp('eu-west-2', '198.51.100.7', FakeAws.instanceId(1));
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    const web = await MachineFactory.new().for(workspace).create({ name: 'web-1', ip_address: '198.51.100.7' });

    (await awsConnect(workspace)).assertSessionHasNoErrors().assertRedirect();

    const integration = await Integration.query().sole();
    const rows = Object.fromEntries((await IntegrationServer.query().get()).map((row) => [row.server_id, row]));
    expect(integration.label).toBe('AWS 123456789012');
    same(integration.meta, { account: FakeAws.ACCOUNT, arn: FakeAws.ARN, region: 'eu-west-2', servers: 2 });
    expect(integration.credential('secret_access_key')).toBe(FakeAws.SECRET);
    const stored = String((await db().selectFrom('integrations').select('credentials').executeTakeFirst())?.credentials);
    expect(stored).not.toContain(FakeAws.SECRET);
    expect(stored).not.toContain(FakeAws.KEY_ID);
    expect(Object.keys(rows).sort()).toStrictEqual(['eu-west-2_' + FakeAws.instanceId(1), 'eu-west-2_' + FakeAws.instanceId(2)]);
    expect(rows['eu-west-2_' + FakeAws.instanceId(1)].machine_id).toBe(web.id);
    expect(rows['eu-west-2_' + FakeAws.instanceId(1)].details).toMatchObject({
        name: 'web-1',
        status: 'running',
        type: 't3.small',
        cores: 2,
        memoryGb: 2,
        diskGb: 40,
        location: 'eu-west-2',
        city: 'London',
        country: 'GB',
        ipv4: '198.51.100.7',
        architecture: 'x86',
        fixedIp: true,
        createdAt: '2026-10-01T09:00:00.000Z',
    });
    expect(rows['eu-west-2_' + FakeAws.instanceId(2)].details).toMatchObject({ status: 'off', ipv4: null, architecture: 'arm', fixedIp: null });
    Http.assertSentCount(Http.recorded().length);
    Http.assertNotSent((request) => !AWS_SIGV4_SHAPE.test(String(request.header('Authorization')[0] ?? '')) || !request.hasHeader('X-Amz-Date'));
    Http.assertNotSent((request) => request.body().includes(FakeAws.SECRET) || request.header('Authorization').join(' ').includes(FakeAws.SECRET));
    expect(await ActivityLine.sentence(await Activity.query().where('action', 'integration.connect').sole())).toBe(owner.name + ' connected AWS 123456789012 (AWS)');
    expect(JSON.stringify(await Activity.query().get())).not.toContain(FakeAws.SECRET);

    const url = workspace.url('/integrations/' + integration.id);
    const show = await actingAs(owner).get(url);
    show.assertInertia((page) =>
        page
            .where('integration.facts', [
                { label: 'AWS account', value: FakeAws.ACCOUNT },
                { label: 'IAM identity', value: 'user/serveros' },
                { label: 'Default region', value: 'London (eu-west-2)' },
                { label: 'Looks in', value: 'London' },
                { label: 'Instances', value: '2' },
            ])
            .where('integration.summary', '2 instances')
            .where('provider.fields.0.key', 'access_key_id')
            .where('provider.fields.0.secret', false)
            .where('provider.fields.0.snippetLabel', 'IAM policy')
            .where('provider.fields.1.secret', true)
            .where('provider.fields.2.value', 'us-east-1')
            .where('provider.fields.2.options.0', { value: 'us-east-1', label: 'N. Virginia (us-east-1)' })
            .where('provider.capabilities.2.description', 'Stops a linked instance, changes its instance type and starts it again. Its EBS disk stays as it is.')
            .missing('integration.credentials'),
    );
    // loadDeferredProps(fn (Assert $reload) => ...): the partial reload the client makes.
    const reload = await deferredOnly(owner, url, show);
    const regions = reload.regions as { list: Row[]; error: unknown };
    expect(regions.list[0]).toStrictEqual({ name: 'us-east-1', city: 'N. Virginia', country: 'US', zone: 'North America', chosen: false, default: false, servers: 0, linked: [] });
    expect(regions.list[1]).toStrictEqual({ name: 'eu-west-2', city: 'London', country: 'GB', zone: 'Europe', chosen: true, default: true, servers: 2, linked: ['web-1'] });
    expect(regions.error).toBeNull();
    expect((reload.servers as { list: Row[] }).list[0].name).toBe('web-1');
    (await actingAs(owner).get(workspace.url(`/machines/${web.id}`))).assertInertia((page) =>
        page
            .where('cloudServer.integration.name', 'AWS')
            .where('cloudServer.server.fixedIp', true)
            .where('cloudServer.rules.disk', 'kept')
            .where('cloudServer.rules.powerCycleSteps', true)
            .where('cloudServer.rules.stopChangesIp', true),
    );
});

test('the connect form shows an IAM policy with exactly the actions ServerOS uses', () => {
    const policy = JSON.parse(AwsProvider.policy());

    expect(policy.Statement[0].Action).toStrictEqual(AwsProvider.ACTIONS);
    expect(policy.Statement[1]).toStrictEqual({ Effect: 'Allow', Action: 'ssm:GetParameter', Resource: 'arn:aws:ssm:*::parameter/aws/service/canonical/ubuntu/*' });
    expect(AwsProvider.ACTIONS).not.toContain('ec2:*');
    for (const action of ['ec2:RunInstances', 'ec2:ModifyInstanceAttribute', 'ec2:CreateSnapshot', 'pricing:GetProducts']) {
        expect(AwsProvider.ACTIONS).toContain(action);
    }
});

test('keys AWS turns down are never saved, and each reason lands on the field to fix', async () => {
    const aws = FakeAws.install();
    const workspace = await WorkspaceFactory.new().create();

    (await awsConnect(workspace, { access_key_id: 'NOTAREALKEYIDATALL' })).assertSessionHasErrors({
        'credentials.access_key_id': 'AWS doesn’t know this access key. Check the access key ID is copied in full and the key is still active in IAM.',
    });
    (await awsConnect(workspace, { secret_access_key: 'not-the-right-secret-for-it' })).assertSessionHasErrors({
        'credentials.secret_access_key': 'AWS says the secret access key doesn’t match the access key ID. Copy the secret again.',
    });
    aws.failNext(
        'DescribeRegions',
        403,
        'UnauthorizedOperation',
        'You are not authorized to perform this operation. User: ' + FakeAws.ARN + ' is not authorized to perform: ec2:DescribeRegions because no identity-based policy allows the ec2:DescribeRegions action.',
    );
    (await awsConnect(workspace)).assertSessionHasErrors({
        'credentials.secret_access_key': 'This access key isn’t allowed to use ec2:DescribeRegions. Add it to the key’s IAM policy.',
    });
    (await awsConnect(workspace, { region: 'ap-southeast-2' })).assertSessionHasErrors({
        'credentials.region': 'Sydney (ap-southeast-2) isn’t turned on for this AWS account. Pick another, or turn it on under Account › AWS Regions.',
    });
    (await awsConnect(workspace, { region: 'mars-north-1' })).assertSessionHasErrors('credentials.region');

    expect(await Integration.query().count()).toBe(0);
    expect(aws.calls.map((call) => call.authorization).join(' ')).not.toContain(FakeAws.SECRET);
});

test('the regions ServerOS looks in are picked on the account page, and one with a linked machine can’t be dropped', async () => {
    const [workspace, , integration, aws] = await awsLinkedMachine();
    const owner = await ownerOf(workspace);
    aws.instance('us-east-1', FakeAws.instanceId(7), 'api-1', '198.51.100.70');
    const api = await MachineFactory.new().for(workspace).create({ name: 'api-1', ip_address: '198.51.100.70' });
    const url = workspace.url(`/integrations/${integration.id}/regions`);

    (await actingAs(owner).put(url, { regions: ['us-east-1', 'eu-west-2'] })).assertSessionHasNoErrors().assertRedirect();

    const fresh = (await integration.fresh())!;
    expect(fresh.settings).toStrictEqual({ regions: ['us-east-1'] });
    expect((fresh.integrationProvider() as AwsProvider).chosenRegions(fresh)).toStrictEqual(['eu-west-2', 'us-east-1']);
    expect(await IntegrationServer.query().where('server_id', 'us-east-1_' + FakeAws.instanceId(7)).value('machine_id')).toBe(api.id);
    expect(await ActivityLine.sentence(await Activity.query().where('action', 'integration.regions').sole())).toBe(
        `${owner.name} changed the regions ServerOS looks in for AWS 123456789012 to eu-west-2, us-east-1`,
    );

    (await actingAs(owner).put(url, { regions: ['eu-west-2', 'us-east-1'] })).assertRedirect();
    (await actingAs(owner).put(url, { regions: ['eu-west-2'] })).assertSessionHasErrors({ regions: 'Keep us-east-1: api-1 is linked to a server there.' });
    (await actingAs(owner).put(url, { regions: ['eu-west-2', 'sa-east-1'] })).assertSessionHasErrors({ regions: 'Pick regions from the list.' });
    (await actingAs(owner).put(url, { regions: [] })).assertSessionHasErrors('regions');

    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: 'viewer' });
    (await actingAs(viewer).put(url, { regions: ['eu-west-2'] })).assertForbidden();
    expect(await Activity.query().where('action', 'integration.regions').count()).toBe(1);
});

test('making an instance resolves Ubuntu from SSM, opens a serveros security group once, and starts it with cloud-init that installs ServerOS', async () => {
    config({ 'daemon.install_ready': true });
    Queue.fake([AdvanceIntegrationOperation]);
    const aws = FakeAws.install()
        .keyPair('eu-west-2', 'sam@laptop', 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFakeLaptopKeyForTests sam@laptop')
        .keyPair('us-east-1', 'ci', 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFakeCiKeyForTests ci');
    aws.notInZone['eu-west-2b'] = ['t3.small'];
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const owner = await ownerOf(workspace);
    const integration = await awsAccount(workspace, 'eu-west-2', { regions: ['us-east-1'] });

    const plans = (await actingAs(owner).getJson(workspace.url(`/integrations/${integration.id}/server-options`))).assertOk();
    const images = plans.json('images') as Row[];
    expect((plans.json('locations') as Row[]).map((l) => l.name)).toStrictEqual(['eu-west-2', 'us-east-1']);
    expect((plans.json('types') as Row[]).map((t) => t.name)).toStrictEqual(['t3.micro', 't3.small', 't3.medium', 't4g.small', 'm7i.large', 'c7i.xlarge', 'm7g.large']);
    expect(plans.json('types.1')).toMatchObject({ name: 't3.small', cores: 2, memoryGb: 2, diskGb: 20, cpu: 'shared', architecture: 'x86', storage: 'ebs', locations: ['eu-west-2', 'us-east-1'] });
    expect(plans.json('types.1.prices.eu-west-2')).toEqual({ monthly: 15.18, hourly: 0.0208 });
    expect(plans.json('types.6')).toMatchObject({ name: 'm7g.large', cpu: 'dedicated', architecture: 'arm' });
    expect(images.map((i) => [i.id, i.architecture, i.recommended])).toStrictEqual([
        ['ubuntu-24.04-x86', 'x86', true],
        ['ubuntu-24.04-arm', 'arm', true],
    ]);
    expect((plans.json('keys') as Row[]).map((k) => k.id)).toStrictEqual(['ci', 'sam@laptop']);
    expect(plans.json('currency')).toBe('USD');
    expect(plans.json('rules.stopChangesIp')).toBe(true);
    expect(plans.json('rules.rootPassword')).toBe(false);

    (
        await actingAs(owner).postJson(workspace.url(`/integrations/${integration.id}/servers`), {
            name: 'web-3',
            location: 'eu-west-2',
            type: 't3.small',
            image: 'ubuntu-24.04-x86',
            keys: ['sam@laptop', 'ci'],
        })
    ).assertCreated();

    expect(aws.paramsOf('GetParameter')).toStrictEqual({ Name: '/aws/service/canonical/ubuntu/server/24.04/stable/current/amd64/hvm/ebs-gp3/ami-id' });
    expect(aws.paramsOf('CreateSecurityGroup')).toMatchObject({
        GroupName: 'serveros',
        VpcId: 'vpc-0' + createHash('md5').update('eu-west-2').digest('hex').slice(0, 12),
        'TagSpecification.1.ResourceType': 'security-group',
    });
    expect((aws.securityGroups['eu-west-2'][0].ipPermissions as Row[]).map((p: Row) => [p.fromPort, (p.ipRanges as Row[])[0].cidrIp, (p.ipv6Ranges as Row[])[0].cidrIpv6])).toStrictEqual([
        [22, '0.0.0.0/0', '::/0'],
        [80, '0.0.0.0/0', '::/0'],
        [443, '0.0.0.0/0', '::/0'],
    ]);
    const run = aws.paramsOf('RunInstances')!;
    expect(run).toMatchObject({
        ImageId: FakeAws.ami('eu-west-2', 'amd64'),
        InstanceType: 't3.small',
        MinCount: '1',
        MaxCount: '1',
        KeyName: 'sam@laptop',
        'NetworkInterface.1.DeviceIndex': '0',
        'NetworkInterface.1.SubnetId': 'subnet-eu-west-2a',
        'NetworkInterface.1.AssociatePublicIpAddress': 'true',
        'NetworkInterface.1.SecurityGroupId.1': aws.securityGroups['eu-west-2'][0].groupId,
        'BlockDeviceMapping.1.DeviceName': '/dev/sda1',
        'BlockDeviceMapping.1.Ebs.VolumeSize': '20',
        'BlockDeviceMapping.1.Ebs.VolumeType': 'gp3',
        'BlockDeviceMapping.1.Ebs.DeleteOnTermination': 'true',
        'MetadataOptions.HttpTokens': 'required',
        'TagSpecification.1.ResourceType': 'instance',
        'TagSpecification.1.Tag.1.Key': 'Name',
        'TagSpecification.1.Tag.1.Value': 'web-3',
        'TagSpecification.1.Tag.2.Key': 'ManagedBy',
        'TagSpecification.1.Tag.2.Value': 'ServerOS',
        'TagSpecification.2.ResourceType': 'volume',
    });
    expect(run.ClientToken).toMatch(/^[0-9a-f-]{36}$/);
    const userData = Buffer.from(String(run.UserData), 'base64').toString('utf8');
    expect(userData.startsWith('#cloud-config\nssh_authorized_keys:\n  - "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFakeCiKeyForTests ci"\n')).toBe(true);
    expect(userData).toContain('hostname: web-3\n');
    expect(userData).toContain('get.docker.com');
    expect(userData).not.toContain('FakeLaptopKey');
    const match = /--token='([a-f0-9]{64})'/.exec(userData);
    const enrolment = await DaemonEnrolment.query().sole();
    expect(createHash('sha256').update(match?.[1] ?? '').digest('hex')).toBe(enrolment.token_hash);

    const operation = await IntegrationOperation.query().sole();
    const row = await IntegrationServer.query().sole();
    expect(operation.only(['kind', 'step', 'action_id'])).toStrictEqual({ kind: 'create', step: 'boot', action_id: null });
    expect(row.server_id.startsWith('eu-west-2_i-')).toBe(true);
    expect(row.details).toMatchObject({ status: 'starting', ipv4: null, diskGb: 20, cores: 2 });
    expect(await ActivityLine.sentence(await Activity.query().where('action', 'machine.server_create').sole())).toBe(`${owner.name} made the server web-3 at AWS (t3.small in London)`);

    const operations = ServerOperations.make();
    expect(await operations.advance(operation)).toBe(5);
    expect(await operations.advance(operation)).toBe(20);
    expect((await operation.fresh())!.step).toBe('install');
    expect(String((await row.fresh())!.details!.ipv4).startsWith('203.0.113.')).toBe(true);
    expect((await row.fresh())!.details!.status).toBe('running');

    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-3' });
    await CloudServers.make().claim(enrolment, machine);
    expect((await row.fresh())!.machine_id).toBe(machine.id);
    expect((await operation.fresh())!.state).toBe('done');

    aws.calls = [];
    (
        await actingAs(owner).postJson(workspace.url(`/integrations/${integration.id}/servers`), {
            name: 'arm-1',
            location: 'eu-west-2',
            type: 't4g.small',
            image: 'ubuntu-24.04-arm',
        })
    ).assertCreated();
    expect(aws.called('ec2')).not.toContain('eu-west-2 CreateSecurityGroup');
    expect(aws.called('ec2')).not.toContain('eu-west-2 AuthorizeSecurityGroupIngress');
    expect(aws.paramsOf('GetParameter')!.Name).toContain('/arm64/');
    expect(aws.paramsOf('RunInstances')).toMatchObject({ ImageId: FakeAws.ami('eu-west-2', 'arm64'), 'NetworkInterface.1.SubnetId': 'subnet-eu-west-2a' });
    expect(aws.paramsOf('RunInstances')).not.toHaveProperty('KeyName');
});

test('a region without a default VPC says so, gives the join token back and makes nothing', async () => {
    config({ 'daemon.install_ready': true });
    Queue.fake([AdvanceIntegrationOperation]);
    const aws = FakeAws.install();
    aws.defaultVpc = false;
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const owner = await ownerOf(workspace);
    const integration = await awsAccount(workspace);

    (
        await actingAs(owner).postJson(workspace.url(`/integrations/${integration.id}/servers`), {
            name: 'web-3',
            location: 'eu-west-2',
            type: 't3.small',
            image: 'ubuntu-24.04-x86',
        })
    ).assertJsonValidationErrors({
        form: 'London (eu-west-2) has no default VPC, so ServerOS has nowhere to put the instance. Make one in the VPC console (Actions › Create default VPC), or pick another region.',
    });

    expect(aws.called('ec2')).not.toContain('eu-west-2 RunInstances');
    expect(await IntegrationOperation.query().count()).toBe(0);
    expect((await DaemonEnrolment.query().sole()).expires_at!.isPast()).toBe(true);
});

test('without pricing permission there are no prices, and the types still show', async () => {
    const aws = FakeAws.install();
    aws.pricingAllowed = false;
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const owner = await ownerOf(workspace);
    const integration = await awsAccount(workspace);

    const plans = (await actingAs(owner).getJson(workspace.url(`/integrations/${integration.id}/server-options`))).assertOk();

    const types = plans.json('types') as Row[];
    expect(types).toHaveLength(7);
    // collect(...)->pluck('prices')->filter(): an empty array is falsy in PHP.
    expect(types.map((t) => t.prices).filter((prices) => Object.keys(prices as Row).length > 0)).toStrictEqual([]);
    expect(aws.called('pricing')).toStrictEqual(['us-east-1 GetProducts']);
});

test('resizing stops the instance, changes its type to one of the same architecture offered in its zone and starts it again', async () => {
    const [workspace, machine, , aws] = await awsLinkedMachine();
    const owner = await ownerOf(workspace);
    const instance = FakeAws.instanceId(1);
    aws.notInZone['eu-west-2a'] = ['c7i.xlarge'];

    const types = (await actingAs(owner).getJson(awsUrl(workspace, machine, '/types'))).assertOk();
    expect((types.json('types') as Row[]).map((t) => t.name)).toStrictEqual(['t3.micro', 't3.medium', 'm7i.large']);
    expect(types.json('types.0')).toMatchObject({ diskGb: 40, monthly: 7.59, architecture: 'x86' });
    expect(types.json('current')).toMatchObject({ name: 't3.small', diskGb: 40 });
    expect(types.json('needsPowerOff')).toBe(true);
    expect(types.json('rules')).toMatchObject({ disk: 'kept', down: true, stopChangesIp: true });
    expect(aws.paramsOf('DescribeInstanceTypeOfferings')).toMatchObject({ LocationType: 'availability-zone', 'Filter.1.Name': 'location', 'Filter.1.Value.1': 'eu-west-2a' });

    (await actingAs(owner).postJson(awsUrl(workspace, machine, '/resize'), { type: 'm7g.large' })).assertUnprocessable().assertJsonValidationErrors('type');

    aws.calls = [];
    (await actingAs(owner).postJson(awsUrl(workspace, machine, '/resize'), { type: 'm7i.large' })).assertCreated();

    const operation = await advanceAll();
    expect(operation.state).toBe('done');
    expect(aws.called('ec2').filter((c) => !c.includes('Describe'))).toStrictEqual(['eu-west-2 StopInstances', 'eu-west-2 ModifyInstanceAttribute', 'eu-west-2 StartInstances']);
    expect(aws.paramsOf('StopInstances')).toMatchObject({ 'InstanceId.1': instance });
    expect(aws.paramsOf('StopInstances')).not.toHaveProperty('Force');
    expect(aws.paramsOf('ModifyInstanceAttribute')).toMatchObject({ InstanceId: instance, 'InstanceType.Value': 'm7i.large' });
    expect(aws.instances['eu-west-2'][instance].instanceType).toBe('m7i.large');
    expect((await cloudServerOf(machine))!.details).toMatchObject({ type: 'm7i.large', memoryGb: 8, diskGb: 40, status: 'running' });
});

test('when the type can’t be changed, the instance is started again and the reason is kept', async () => {
    const [workspace, machine, , aws] = await awsLinkedMachine();
    const owner = await ownerOf(workspace);
    aws.failNext('ModifyInstanceAttribute', 400, 'Unsupported', 'The instance configuration for this AWS Marketplace product is not supported.');

    (await actingAs(owner).postJson(awsUrl(workspace, machine, '/resize'), { type: 't3.medium' })).assertCreated();
    const operation = await advanceAll();

    expect(operation.state).toBe('failed');
    expect(operation.error).toBe('The instance configuration for this AWS Marketplace product is not supported. ServerOS turned it back on.');
    expect(aws.called('ec2')).toContain('eu-west-2 StartInstances');
    expect(aws.instances['eu-west-2'][FakeAws.instanceId(1)].instanceType).toBe('t3.small');
});

test('restart reboots the instance, and power cycle stops it hard and starts it once it’s off', async () => {
    const [workspace, machine, , aws] = await awsLinkedMachine();
    const owner = await ownerOf(workspace);
    Queue.fake([AdvanceIntegrationOperation]);
    const instance = FakeAws.instanceId(1);

    (await actingAs(owner).postJson(awsUrl(workspace, machine, '/reboot'))).assertOk().assertJson({ message: 'Restarting web-1 through AWS.' });
    expect(aws.paramsOf('RebootInstances')).toMatchObject({ 'InstanceId.1': instance });

    const cycle = (await actingAs(owner).postJson(awsUrl(workspace, machine, '/power-cycle')))
        .assertOk()
        .assertJson({ message: 'Power cycling web-1 through AWS. It turns off and starts again, which takes a few minutes.' });
    expect(cycle.json('operation.kind')).toBe('power_cycle');
    expect((cycle.json('operation.steps') as Row[]).map((s) => s.key)).toStrictEqual(['stop', 'start']);
    (await actingAs(owner).postJson(awsUrl(workspace, machine, '/power-cycle'))).assertJsonValidationErrors({ form: 'Something else is changing this server. Wait for it to finish.' });

    const operation = await advanceAll();
    expect(operation.state).toBe('done');
    expect(aws.paramsOf('StopInstances')).toMatchObject({ 'InstanceId.1': instance, Force: 'true' });
    expect(aws.called('ec2')).toContain('eu-west-2 StartInstances');
    expect(aws.instances['eu-west-2'][instance].instanceState.name).toBe('running');
    expect(await actions()).toStrictEqual(['machine.server_reboot', 'machine.server_power_cycle']);
    expect(await ActivityLine.sentence(await Activity.query().where('action', 'machine.server_power_cycle').sole())).toBe(`${owner.name} power cycled web-1 through AWS`);

    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: 'viewer' });
    (await actingAs(viewer).postJson(awsUrl(workspace, machine, '/power-cycle'))).assertForbidden();
});

test('a stop without an Elastic IP gives the instance a new public address, and the machine stays linked', async () => {
    const instance = FakeAws.instanceId(1);
    FakeAws.install().instance('eu-west-2', instance, 'web-1', '198.51.100.7');
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const owner = await ownerOf(workspace);
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1', ip_address: '198.51.100.7' });
    const integration = await awsAccount(workspace);
    await CloudServers.make().sync(integration);
    expect((await cloudServerOf(machine))!.details!.fixedIp).toBe(false);

    Queue.fake([AdvanceIntegrationOperation]);
    (await actingAs(owner).postJson(awsUrl(workspace, machine, '/power-cycle'))).assertOk();
    await advanceAll();

    const row = (await cloudServerOf(machine))!;
    expect(row.details!.ipv4).not.toBe('198.51.100.7');
    expect(String(row.details!.ipv4).startsWith('198.51.100.')).toBe(true);
    expect(row.machine_id).toBe(machine.id);
});

test('snapshots are EBS snapshots of the root volume, newest first, taken without stopping it and deleted once ready', async () => {
    const [workspace, machine, , aws] = await awsLinkedMachine();
    const owner = await ownerOf(workspace);
    const volume = aws.volumeOf('eu-west-2', FakeAws.instanceId(1));
    aws.snapshots['eu-west-2'] ??= {};
    aws.snapshots['eu-west-2']['snap-0older'] = FakeAws.snapshotOf('snap-0older', volume, 'before upgrade', 'completed', '2026-11-02T09:00:00.000Z', 40);
    aws.snapshots['eu-west-2']['snap-0newer'] = FakeAws.snapshotOf('snap-0newer', volume, 'nightly', 'completed', '2026-11-20T09:00:00.000Z', 40, [{ key: 'Name', value: 'db-1 nightly' }]);
    aws.snapshots['eu-west-2']['snap-0other'] = FakeAws.snapshotOf('snap-0other', 'vol-0someoneelse', 'not this one');

    (await actingAs(owner).getJson(awsUrl(workspace, machine, '/snapshots')))
        .assertOk()
        .assertJsonCount(2, 'snapshots')
        .assertJsonPath('snapshots.0', { id: 'eu-west-2_snap-0newer', name: 'db-1 nightly', status: 'available', sizeGb: null, diskGb: 40, createdAt: '2026-11-20T09:00:00.000Z' })
        .assertJsonPath('snapshots.1.id', 'eu-west-2_snap-0older');
    expect(aws.paramsOf('DescribeSnapshots')).toMatchObject({ 'Owner.1': 'self', 'Filter.1.Name': 'volume-id', 'Filter.1.Value.1': volume });

    const taken = (await actingAs(owner).postJson(awsUrl(workspace, machine, '/snapshots'), { name: 'before resize' })).assertCreated();
    expect(taken.json('snapshot.status')).toBe('creating');
    expect(aws.paramsOf('CreateSnapshot')).toMatchObject({ VolumeId: volume, Description: 'before resize', 'TagSpecification.1.ResourceType': 'snapshot', 'TagSpecification.1.Tag.1.Value': 'before resize' });
    expect(aws.called('ec2')).not.toContain('eu-west-2 StopInstances');

    (await actingAs(owner).deleteJson(awsUrl(workspace, machine, '/snapshots/' + String(taken.json('snapshot.id'))))).assertJsonValidationErrors({
        form: 'It’s still being taken. Delete it once it’s ready.',
    });
    aws.failNext('DeleteSnapshot', 400, 'InvalidSnapshot.InUse', 'The snapshot snap-0older is currently in use by ami-0fake');
    (await actingAs(owner).deleteJson(awsUrl(workspace, machine, '/snapshots/eu-west-2_snap-0older'))).assertJsonValidationErrors({
        form: 'An AMI uses this snapshot, so AWS won’t delete it. Deregister the AMI first.',
    });
    (await actingAs(owner).deleteJson(awsUrl(workspace, machine, '/snapshots/eu-west-2_snap-0older'))).assertOk();

    expect(aws.paramsOf('DeleteSnapshot')).toMatchObject({ SnapshotId: 'snap-0older' });
    expect(Object.keys(aws.snapshots['eu-west-2'])).not.toContain('snap-0older');
    expect(await actions()).toStrictEqual(['machine.snapshot_create', 'machine.snapshot_delete']);
});

test('deleting the server terminates the instance and can keep the machine', async () => {
    const [workspace, machine, , aws] = await awsLinkedMachine();
    const owner = await ownerOf(workspace);

    (await actingAs(owner).delete(awsUrl(workspace, machine, ''), { confirm: 'web-2' })).assertSessionHasErrors('confirm');
    (await actingAs(owner).delete(awsUrl(workspace, machine, ''), { confirm: 'web-1', keep: true })).assertRedirect();

    expect(aws.paramsOf('TerminateInstances')).toMatchObject({ 'InstanceId.1': FakeAws.instanceId(1) });
    expect(aws.instances['eu-west-2'][FakeAws.instanceId(1)].instanceState.name).toBe('shutting-down');
    expect(await machine.fresh()).not.toBeNull();
    expect(await IntegrationServer.query().count()).toBe(0);
    expect(await ActivityLine.sentence(await Activity.query().where('action', 'machine.server_delete').sole())).toBe(`${owner.name} deleted the server of web-1 at AWS, and kept the machine`);
});

test('throttled AWS calls are tried again, reads are tried again when EC2 is down, but a reboot is never sent twice', async () => {
    const [workspace, machine, integration, aws] = await awsLinkedMachine();
    const owner = await ownerOf(workspace);

    aws.failNext('DescribeInstances', 503, 'RequestLimitExceeded', 'Request limit exceeded.');
    aws.failNext('DescribeInstances', 500, 'InternalError', 'An internal error has occurred.');
    expect((await CloudServers.make().sync(integration)).length).toBe(1);
    expect(aws.called('ec2').filter((c) => c === 'eu-west-2 DescribeInstances')).toHaveLength(3);

    aws.calls = [];
    aws.failNext('RebootInstances', 500, 'InternalError', 'An internal error has occurred.');
    (await actingAs(owner).postJson(awsUrl(workspace, machine, '/reboot'))).assertJsonValidationErrors({ form: 'AWS isn’t answering properly right now. Try again in a few minutes.' });
    expect(aws.called('ec2')).toStrictEqual(['eu-west-2 RebootInstances']);

    aws.calls = [];
    aws.failNext('RebootInstances', 503, 'RequestLimitExceeded', 'Request limit exceeded.');
    (await actingAs(owner).postJson(awsUrl(workspace, machine, '/reboot'))).assertOk();
    expect(aws.called('ec2')).toStrictEqual(['eu-west-2 RebootInstances', 'eu-west-2 RebootInstances']);
});

test('a key that loses EC2 access marks the account failing, and the error names what’s missing', async () => {
    const [, machine, integration, aws] = await awsLinkedMachine();
    aws.failNext(
        'DescribeInstances',
        403,
        'UnauthorizedOperation',
        'You are not authorized to perform this operation. User: ' + FakeAws.ARN + ' is not authorized to perform: ec2:DescribeInstances because no identity-based policy allows the ec2:DescribeInstances action.',
    );

    const sync = CloudServers.make().sync(integration);
    await expect(sync).rejects.toThrow(IntegrationFailed);
    await expect(sync).rejects.toThrow('This access key isn’t allowed to use ec2:DescribeInstances. Add it to the key’s IAM policy.');
    expect((await integration.fresh())!.status).toBe(Integration.FAILING);
    expect(await cloudServerOf(machine)).not.toBeNull();
});
