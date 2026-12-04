import { afterEach, describe, expect, test } from 'vitest';
import { Http, resetHttpFakes } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { FakeAws } from './FakeAws';
import { AwsSigner } from './support/AwsSigner';

/** An EC2/STS Query API call, signed the way AwsClient signs it. */
const query = (service: string, region: string, fields: Record<string, string>, keyId: string = FakeAws.KEY_ID, secret: string = FakeAws.SECRET) => {
    const signer = new AwsSigner(keyId, secret);
    const body = Object.entries(fields)
        .map(([key, value]) => AwsSigner.encode(key) + '=' + AwsSigner.encode(value))
        .join('&');

    return Http.withBody(body, 'application/x-www-form-urlencoded; charset=utf-8')
        .withHeaders({ Accept: 'text/xml' })
        .withRequestMiddleware((request) => signer.sign(request, region, service, now()))
        .post(`https://${service}.${region}.amazonaws.com`);
};

const ec2 = (region: string, action: string, fields: Record<string, string> = {}) => query('ec2', region, { Action: action, Version: '2016-11-15', ...fields });

/** An SSM or Price List JSON call. */
const json = (url: string, service: string, region: string, target: string, body: Record<string, unknown>) => {
    const signer = new AwsSigner(FakeAws.KEY_ID, FakeAws.SECRET);

    return Http.withBody(JSON.stringify(body), 'application/x-amz-json-1.1')
        .withHeaders({ Accept: 'application/json', 'X-Amz-Target': target })
        .withRequestMiddleware((request) => signer.sign(request, region, service, now()))
        .post(url);
};

afterEach(() => resetHttpFakes());

describe('AwsSigner', () => {
    // From AWS's SigV4 test suite, as tests/Feature/Integrations/AwsSignatureTest.php keeps them.
    const at = new Date('2015-08-30T12:36:00Z');
    const signer = new AwsSigner('AKIDEXAMPLE', 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY');

    test.each([
        ['GET', '/', 'Param2=value2&Param1=value1', { Host: ['example.amazonaws.com'], 'X-Amz-Date': ['20150830T123600Z'] }, '', 'host;x-amz-date', 'b97d918cfa904a5beff61c982a1b6f458b799221646efd99d3219ec94cdf2500'],
        ['GET', '/ሴ', '', { Host: ['example.amazonaws.com'], 'X-Amz-Date': ['20150830T123600Z'] }, '', 'host;x-amz-date', '8318018e0b0f223aa2bbf98705b62bb787dc9c0e678f255a891fd03141be5d85'],
        [
            'GET',
            '/',
            '',
            { Host: ['example.amazonaws.com'], 'My-Header1': [' value1'], 'My-Header2': [' "a   b   c"'], 'X-Amz-Date': ['20150830T123600Z'] },
            '',
            'host;my-header1;my-header2;x-amz-date',
            'acc3ed3afb60bb290fc8d2dd0098b9911fcaa05412b367055dee359757a9c736',
        ],
        [
            'POST',
            '/',
            '',
            { 'Content-Type': ['application/x-www-form-urlencoded; charset=utf8'], Host: ['example.amazonaws.com'], 'X-Amz-Date': ['20150830T123600Z'] },
            'Param1=value1',
            'content-type;host;x-amz-date',
            '1a72ec8f64bd914b0e42e42607c7fbce7fb2c7465f63e3092b3b0d39fa77a6fe',
        ],
    ])('matches the SigV4 suite: %s %s', (method, path, query, headers, body, signed, signature) => {
        expect(signer.authorization(method, path, query, headers, body, 'us-east-1', 'service', at)).toBe(
            `AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, SignedHeaders=${signed}, Signature=${signature}`,
        );
    });

    test('derives the signing key and canonical request as AWS documents', () => {
        expect(AwsSigner.signingKey('wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY', at, 'us-east-1', 'iam').toString('hex')).toBe('c4afb1cc5771d871763a393e44b703571b55cc28424d1a5e86da6ed3c154a4b9');
        const [canonical] = AwsSigner.canonicalRequest('GET', '/', 'Param2=value2&Param1=value1', { Host: 'example.amazonaws.com', 'X-Amz-Date': '20150830T123600Z' }, 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
        expect(AwsSigner.stringToSign(at, AwsSigner.scope(at, 'us-east-1', 'service'), canonical)).toBe(
            'AWS4-HMAC-SHA256\n20150830T123600Z\n20150830/us-east-1/service/aws4_request\n816cd5b414d056048ba4f7c5386d6e0533120fb1fcfa93762cf0fc39e2cf19e0',
        );
    });
});

describe('FakeAws', () => {
    test('answers STS GetCallerIdentity and records the call', async () => {
        const aws = FakeAws.install();
        const response = await query('sts', 'us-east-1', { Action: 'GetCallerIdentity', Version: '2011-06-15' });
        expect(response.status()).toBe(200);
        expect(response.body()).toBe(
            '<?xml version="1.0" encoding="UTF-8"?>\n<GetCallerIdentityResponse xmlns="https://sts.amazonaws.com/doc/2011-06-15/"><GetCallerIdentityResult><Arn>arn:aws:iam::123456789012:user/serveros</Arn><UserId>AIDAFAKEUSERFORTESTS</UserId><Account>123456789012</Account></GetCallerIdentityResult><ResponseMetadata><RequestId>fake-request</RequestId></ResponseMetadata></GetCallerIdentityResponse>',
        );
        expect(aws.called()).toEqual(['us-east-1 GetCallerIdentity']);
        expect(aws.calls[0].authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=FAKEAWSKEYIDFORTESTS\/\d{8}\/us-east-1\/sts\/aws4_request, SignedHeaders=content-type;host;x-amz-date, Signature=[0-9a-f]{64}$/);
        expect(aws.paramsOf('GetCallerIdentity')).toEqual({ Action: 'GetCallerIdentity', Version: '2011-06-15' });
    });

    test('lists instances in a region, with elastic IPs and paging', async () => {
        const aws = FakeAws.install()
            .instance('eu-west-2', FakeAws.instanceId(1), 'web-1', '198.51.100.7', { disk: 40 })
            .instance('eu-west-2', FakeAws.instanceId(2), 'worker', null, { instanceState: { code: 80, name: 'stopped' }, instanceType: 't4g.small' })
            .elasticIp('eu-west-2', '198.51.100.7', FakeAws.instanceId(1));
        expect(aws.volumes['eu-west-2'][aws.volumeOf('eu-west-2', FakeAws.instanceId(1))]).toBe(40);
        expect(aws.instances['eu-west-2'][FakeAws.instanceId(2)].architecture).toBe('arm64');

        const page = await ec2('eu-west-2', 'DescribeInstances', { MaxResults: '1' });
        expect(page.body()).toContain('<reservationId>r-0fa00000000000001</reservationId>');
        expect(page.body()).toContain('<tagSet><item><key>Name</key><value>web-1</value></item></tagSet>');
        expect(page.body()).toContain('<nextToken>MQ==</nextToken>');
        expect(page.body()).not.toContain('worker');
        const next = await ec2('eu-west-2', 'DescribeInstances', { MaxResults: '1', NextToken: 'MQ==' });
        expect(next.body()).toContain('<instanceType>t4g.small</instanceType>');
        expect(next.body()).not.toContain('nextToken');

        const addresses = await ec2('eu-west-2', 'DescribeAddresses', { 'Filter.1.Name': 'instance-id', 'Filter.1.Value.1': FakeAws.instanceId(1) });
        expect(addresses.body()).toContain('<addressesSet><item><publicIp>198.51.100.7</publicIp><allocationId>eipalloc-0fa0</allocationId><domain>vpc</domain><instanceId>i-0fa00000000000001</instanceId></item></addressesSet>');
        expect(aws.called('ec2')).toEqual(['eu-west-2 DescribeInstances', 'eu-west-2 DescribeInstances', 'eu-west-2 DescribeAddresses']);
    });

    test('runs an instance that settles after a read, and is idempotent on its client token', async () => {
        const aws = FakeAws.install().keyPair('eu-west-2', 'sam@laptop', 'ssh-ed25519 AAAA sam@laptop');
        const group = await ec2('eu-west-2', 'CreateSecurityGroup', { GroupName: 'serveros', GroupDescription: 'ServerOS', VpcId: 'vpc-x' });
        const groupId = /<groupId>(sg-[0-9a-f]+)<\/groupId>/.exec(group.body())?.[1] as string;
        const fields = {
            ImageId: FakeAws.ami('eu-west-2', 'amd64'),
            InstanceType: 't3.small',
            MinCount: '1',
            MaxCount: '1',
            KeyName: 'sam@laptop',
            UserData: Buffer.from('#cloud-config\n').toString('base64'),
            'NetworkInterface.1.SubnetId': 'subnet-eu-west-2a',
            'NetworkInterface.1.SecurityGroupId.1': groupId,
            ClientToken: 'token-1',
            'TagSpecification.1.Tag.1.Key': 'Name',
            'TagSpecification.1.Tag.1.Value': 'api-1',
        };
        const run = await ec2('eu-west-2', 'RunInstances', fields);
        expect(run.status()).toBe(200);
        const id = FakeAws.instanceId(902);
        expect(run.body()).toContain(`<instanceId>${id}</instanceId>`);
        expect(run.body()).toContain('<name>pending</name>');
        expect(run.body()).not.toContain('userData');
        expect(aws.instances['eu-west-2'][id].userData).toBe('#cloud-config\n');

        const again = await ec2('eu-west-2', 'RunInstances', fields);
        expect(again.body()).toContain(`<instanceId>${id}</instanceId>`);
        expect(Object.keys(aws.instances['eu-west-2'])).toEqual([id]);

        expect((await ec2('eu-west-2', 'DescribeInstances', { 'InstanceId.1': id })).body()).toContain('<name>pending</name>');
        const settled = (await ec2('eu-west-2', 'DescribeInstances', { 'InstanceId.1': id })).body();
        expect(settled).toContain('<name>running</name>');
        expect(settled).toContain('<ipAddress>203.0.113.102</ipAddress>');
    });

    test('turns down a bad run with AWS error XML', async () => {
        FakeAws.install();
        const response = await ec2('eu-west-2', 'RunInstances', { ImageId: FakeAws.ami('eu-west-2', 'arm64'), InstanceType: 't3.small' });
        expect(response.status()).toBe(400);
        expect(response.body()).toBe(
            '<?xml version="1.0" encoding="UTF-8"?>\n<Response><Errors><Error><Code>InvalidParameterValue</Code><Message>The architecture of the image doesn\'t match the instance type.</Message></Error></Errors><RequestID>fake-error</RequestID></Response>',
        );
        expect((await ec2('eu-west-2', 'StartInstances', { 'InstanceId.1': 'i-nope' })).body()).toContain("<Code>InvalidInstanceID.NotFound</Code><Message>The instance ID 'i-nope' does not exist</Message>");
        expect((await ec2('ap-south-1', 'DescribeInstances')).status()).toBe(401);
    });

    test('checks the signature like AWS', async () => {
        const aws = FakeAws.install();
        const wrongSecret = await query('ec2', 'us-east-1', { Action: 'DescribeRegions', Version: '2016-11-15' }, FakeAws.KEY_ID, 'not-the-secret');
        expect(wrongSecret.status()).toBe(403);
        expect(wrongSecret.body()).toContain('<Code>SignatureDoesNotMatch</Code><Message>The request signature we calculated does not match the signature you provided. Check your AWS Secret Access Key and signing method.</Message>');

        const wrongKey = await query('sts', 'us-east-1', { Action: 'GetCallerIdentity' }, 'AKIAOTHERKEY');
        expect(wrongKey.status()).toBe(403);
        expect(wrongKey.body()).toContain('<Code>InvalidClientTokenId</Code>');

        const unsigned = await Http.asForm().post('https://ec2.us-east-1.amazonaws.com', { Action: 'DescribeRegions', Version: '2016-11-15' });
        expect(unsigned.status()).toBe(400);
        expect(unsigned.body()).toContain('<Code>IncompleteSignature</Code>');
        expect(aws.called()).toEqual(['us-east-1 DescribeRegions', 'us-east-1 GetCallerIdentity', 'us-east-1 DescribeRegions']);
    });

    test('fails the next call to an action, then answers again', async () => {
        const aws = FakeAws.install();
        aws.failNext('DescribeRegions', 403, 'UnauthorizedOperation', 'You are not authorized to perform this operation.');
        const failed = await ec2('us-east-1', 'DescribeRegions');
        expect(failed.status()).toBe(403);
        expect(failed.body()).toContain('<Code>UnauthorizedOperation</Code><Message>You are not authorized to perform this operation.</Message>');
        const ok = await ec2('us-east-1', 'DescribeRegions');
        expect(ok.body()).toContain('<regionInfo><item><regionName>us-east-1</regionName><regionEndpoint>ec2.us-east-1.amazonaws.com</regionEndpoint>');
    });

    test('answers SSM and the Price List API as JSON', async () => {
        const aws = FakeAws.install();
        const name = '/aws/service/canonical/ubuntu/server/24.04/stable/current/arm64/hvm/ebs-gp3/ami-id';
        const ssm = await json('https://ssm.eu-west-2.amazonaws.com', 'ssm', 'eu-west-2', 'AmazonSSM.GetParameter', { Name: name });
        expect(ssm.json()).toEqual({ Parameter: { Name: name, Type: 'String', Value: FakeAws.ami('eu-west-2', 'arm64'), Version: 7, DataType: 'aws:ec2:image' } });

        const missing = await json('https://ssm.eu-west-2.amazonaws.com', 'ssm', 'eu-west-2', 'AmazonSSM.GetParameter', { Name: '/nope' });
        expect(missing.status()).toBe(400);
        expect(missing.json()).toEqual({ __type: 'ParameterNotFound', message: 'Parameter /nope not found.' });
        expect(missing.header('x-amzn-ErrorType')).toBe('ParameterNotFound:');

        const filters = [
            { Type: 'TERM_MATCH', Field: 'operatingSystem', Value: 'Linux' },
            { Type: 'TERM_MATCH', Field: 'regionCode', Value: 'eu-west-2' },
            { Type: 'ANY_OF', Field: 'instanceType', Value: 't3.micro,x9.huge' },
        ];
        const prices = await json('https://api.pricing.us-east-1.amazonaws.com', 'pricing', 'us-east-1', 'AWSPriceListService.GetProducts', { ServiceCode: 'AmazonEC2', Filters: filters });
        const list = prices.json('PriceList') as string[];
        expect(list).toHaveLength(1);
        expect(list[0]).toContain('"pricePerUnit":{"USD":"0.0104000000"},"description":"$0.0104 per On Demand Linux t3.micro Instance Hour"');
        expect(aws.called()).toEqual(['eu-west-2 GetParameter', 'eu-west-2 GetParameter', 'us-east-1 GetProducts']);

        aws.pricingAllowed = false;
        const denied = await json('https://api.pricing.us-east-1.amazonaws.com', 'pricing', 'us-east-1', 'AWSPriceListService.GetProducts', { ServiceCode: 'AmazonEC2', Filters: filters });
        expect(denied.json('__type')).toBe('AccessDeniedException');
    });
});
