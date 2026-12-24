/**
 * App\Support\Integrations\Aws\AwsClient: AWS's APIs, signed with Signature Version 4 by
 * AwsSigner: the EC2 and STS Query APIs (form-encoded POSTs answered in XML), and the
 * JSON 1.1 APIs of Systems Manager and the Price List Query API. One access key reaches
 * every region; each call names its own.
 *
 *   const client = new AwsClient(keyId, secret);
 *   await client.ec2('eu-west-2', 'DescribeInstances', AwsClient.filters({ 'instance-state-name': ['running'] }));
 *   await client.ssm('eu-west-2', 'GetParameter', { Name: '/aws/service/...' });
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { ConnectionException, type PendingRequest, RequestException, type Response } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { strval } from '@/server/laravel/php';
import { dig, isArrayValue, type Row } from '../cloud';
import { IntegrationFailed } from '../IntegrationFailed';
import { type Json, ProviderClient } from '../ProviderClient';
import { AwsRegions } from './AwsRegions';
import { AwsSigner } from './AwsSigner';

const MAX_PAGES = 20;

const THROTTLED = ['Throttling', 'ThrottlingException', 'RequestLimitExceeded', 'TooManyRequestsException', 'RequestThrottled', 'RequestThrottledException', 'ProvisionedThroughputExceededException'];

const UNKNOWN_KEY = ['AuthFailure', 'InvalidClientTokenId', 'UnrecognizedClientException', 'InvalidAccessKeyId'];

const NOT_ALLOWED = ['UnauthorizedOperation', 'AccessDenied', 'AccessDeniedException'];

interface Call {
    service: string;
    region: string;
    url: string;
    body: string;
    type: string;
    accept: string;
    target: string | null;
    json: boolean;
    retry: boolean;
}

export class AwsClient extends ProviderClient {
    static readonly EC2_VERSION = '2016-11-15';

    static readonly STS_VERSION = '2011-06-15';

    static readonly ELB_VERSION = '2015-12-01';

    static readonly PRICING_REGION = 'us-east-1';

    private static readonly NO_CALL: Call = { service: 'ec2', region: 'us-east-1', url: 'https://ec2.us-east-1.amazonaws.com', body: '', type: '', accept: 'text/xml', target: null, json: false, retry: false };

    // The call being sent, kept per async context so calls running at once on one client don't share it.
    private readonly calls = new AsyncLocalStorage<Call>();

    private get call(): Call {
        return this.calls.getStore() ?? AwsClient.NO_CALL;
    }

    constructor(
        private readonly keyId: string,
        private readonly secret: string,
    ) {
        super();
    }

    /** An EC2 Query API action. Describe actions are reads, tried again when EC2 is busy; anything else only when EC2 turned it away unread. */
    async ec2(region: string, action: string, params: Row = {}, repeatable = false): Promise<Json> {
        return this.query('ec2', region, action, AwsClient.EC2_VERSION, params, repeatable || action.startsWith('Describe'));
    }

    /** Every page of an EC2 Describe action's list. */
    async ec2All(region: string, action: string, params: Row, key: string, page: number | null = 1000): Promise<Row[]> {
        const items: Row[] = [];
        let token: string | null = null;
        for (let i = 0; i < MAX_PAGES; i++) {
            const body = await this.ec2(region, action, { ...params, MaxResults: page, NextToken: token });
            items.push(...AwsClient.items(body[key] ?? null));
            const next = body.nextToken ?? null;
            if (typeof next !== 'string' || next === '' || next === token) break;
            token = next;
        }

        return items;
    }

    async sts(region: string, action: string, params: Row = {}): Promise<Json> {
        return this.query('sts', region, action, AwsClient.STS_VERSION, params, true);
    }

    /** An Elastic Load Balancing v2 (ALB/NLB) Query API action. */
    async elb(region: string, action: string, params: Row = {}, repeatable = false): Promise<Json> {
        return this.query('elasticloadbalancing', region, action, AwsClient.ELB_VERSION, params, repeatable || action.startsWith('Describe'));
    }

    /** A Systems Manager action, like GetParameter. */
    async ssm(region: string, action: string, body: Row): Promise<Json> {
        return this.json('ssm', region, 'https://ssm.' + this.checked(region) + '.amazonaws.com', 'AmazonSSM.' + action, body);
    }

    /** A Price List Query API action, like GetProducts. Prices are the same from every endpoint, so it always asks the one in us-east-1. */
    async pricing(action: string, body: Row): Promise<Json> {
        return this.json('pricing', AwsClient.PRICING_REGION, 'https://api.pricing.' + AwsClient.PRICING_REGION + '.amazonaws.com', 'AWSPriceListService.' + action, body);
    }

    /** filter name => value or values, as AWS's Filter list. */
    static filters(names: Record<string, unknown>): { Filter: { Name: string; Value: string[] }[] } {
        const filters: { Name: string; Value: string[] }[] = [];
        for (const [name, list] of Object.entries(names)) {
            filters.push({ Name: name, Value: (Array.isArray(list) ? list : [list]).map(strval) });
        }

        return { Filter: filters };
    }

    /** A Query API list (item or member elements) as arrays. */
    static items(value: unknown): Row[] {
        if (!Array.isArray(value)) return [];

        return value.filter((item): item is Row => isArrayValue(item));
    }

    static tags(resource: Row): Record<string, string> {
        const tags: Record<string, string> = {};
        for (const tag of AwsClient.items(resource.tagSet ?? null)) {
            if (typeof tag.key === 'string') tags[tag.key] = typeof tag.value === 'string' ? tag.value : '';
        }

        return tags;
    }

    /** Query API parameters as AWS names them: lists numbered from 1 (Filter.1.Value.2), structures joined with dots, nulls left out. */
    static flatten(params: Row | unknown[], prefix = ''): Record<string, string> {
        const out: Record<string, string> = {};
        const entries: [string | number, unknown][] = Array.isArray(params) ? params.map((v, i) => [i, v]) : Object.entries(params);
        for (const [key, value] of entries) {
            const name = prefix === '' ? String(key) : prefix + '.' + (typeof key === 'number' ? key + 1 : key);
            if (value !== null && typeof value === 'object') {
                for (const [k, v] of Object.entries(AwsClient.flatten(value as Row, name))) {
                    if (!(k in out)) out[k] = v;
                }
            } else if (value !== null && value !== undefined) {
                if (!(name in out)) out[name] = typeof value === 'boolean' ? (value ? 'true' : 'false') : strval(value);
            }
        }

        return out;
    }

    /** An XML answer as arrays: elements become keys, lists of item or member elements become lists, and text becomes strings. */
    static xml(body: string): Row {
        if (body.trim() === '') return {};
        const root = parseXml(body);
        if (root === null) return {};
        const value = AwsClient.node(root);

        return value !== null && typeof value === 'object' ? (value as Row) : {};
    }

    static errorCode(response: Response): string | null {
        const type = response.header('x-amzn-ErrorType');
        const json = safeJson(response);
        let code: unknown;
        if (isArrayValue(json) && typeof json.__type === 'string') code = json.__type;
        else if (isArrayValue(json) && typeof json.code === 'string') code = json.code;
        else if (type !== '') code = type;
        else code = AwsClient.xmlError(response).Code ?? null;
        if (typeof code !== 'string' || code === '') return null;
        if (code.includes('#')) code = code.slice(code.lastIndexOf('#') + 1);

        return (code as string).split(':')[0];
    }

    protected baseUrl(): string {
        return this.call.url;
    }

    protected providerName(): string {
        return 'AWS';
    }

    protected headers(): Record<string, string> {
        return {};
    }

    protected override request(): PendingRequest {
        const call = this.call;
        const signer = new AwsSigner(this.keyId, this.secret);
        const headers: Record<string, string> = { Accept: call.accept };
        if (call.target !== null) headers['X-Amz-Target'] = call.target;

        return super
            .request()
            .withBody(call.body, call.type)
            .withHeaders(headers)
            .withRequestMiddleware((request) => signer.sign(request, call.region, call.service, now()));
    }

    protected override decode(response: Response): Json {
        return this.call.json ? super.decode(response) : AwsClient.xml(response.body());
    }

    protected override providerMessage(response: Response): string | null {
        const json = safeJson(response);
        if (isArrayValue(json)) {
            const message = json.message ?? json.Message ?? null;
            return typeof message === 'string' ? message : null;
        }
        const message = AwsClient.xmlError(response).Message ?? null;

        return typeof message === 'string' ? message : null;
    }

    protected override failure(response: Response): IntegrationFailed | null {
        const code = AwsClient.errorCode(response) ?? '';
        const said = this.providerMessage(response) ?? '';
        const status = response.status();
        const region = this.call.region;

        if (UNKNOWN_KEY.includes(code)) {
            return IntegrationFailed.hint(this.t('AWS doesn’t know this access key. Check the access key ID is copied in full and the key is still active in IAM.'), IntegrationFailed.CREDENTIALS, status, 'access_key_id');
        }
        if (code === 'SignatureDoesNotMatch') {
            return IntegrationFailed.hint(this.t('AWS says the secret access key doesn’t match the access key ID. Copy the secret again.'), IntegrationFailed.CREDENTIALS, status, 'secret_access_key');
        }
        if (['RequestExpired', 'RequestTimeTooSkewed'].includes(code) || said.toLowerCase().includes('signature expired')) {
            return new IntegrationFailed(this.t('AWS turned the request down because this panel’s clock is off. Check the server’s time is kept in sync.'), IntegrationFailed.UNAVAILABLE, status);
        }
        if (NOT_ALLOWED.includes(code)) {
            const m = /perform: ([a-z0-9-]+:[A-Za-z0-9]+)/.exec(said);
            return new IntegrationFailed(
                m !== null
                    ? this.t('This access key isn’t allowed to use :action. Add it to the key’s IAM policy.', { action: m[1] })
                    : this.t('This access key isn’t allowed to do that. Check its IAM policy has everything in the policy on the connect form.'),
                IntegrationFailed.PERMISSION,
                status,
            );
        }
        if (code === 'OptInRequired') {
            return new IntegrationFailed(this.t('AWS says this account can’t use :region yet. If it’s a region you have to turn on, turn it on under Account › AWS Regions.', { region }));
        }
        if (code === 'Blocked') return new IntegrationFailed(this.t('AWS has blocked this account. Check the AWS console.'), IntegrationFailed.PERMISSION, status);
        if (status === 429 || THROTTLED.includes(code)) {
            return new IntegrationFailed(this.t('AWS is limiting requests from this account right now. Try again in a few minutes.'), IntegrationFailed.RATE_LIMITED, status);
        }
        if (code === 'InsufficientInstanceCapacity') {
            return new IntegrationFailed(this.t('AWS has no room for this instance type in :region right now. Pick another type, or try again later.', { region }), IntegrationFailed.INVALID, status);
        }
        if (['InstanceLimitExceeded', 'VcpuLimitExceeded'].includes(code)) {
            return new IntegrationFailed(
                this.t('This account has used its vCPU limit for this kind of instance in :region. Ask AWS for more under Service Quotas, or stop another instance first.', { region }),
                IntegrationFailed.INVALID,
                status,
            );
        }
        if (['IncorrectInstanceState', 'IncorrectState'].includes(code)) {
            return new IntegrationFailed(this.t('The instance isn’t in a state that allows that right now. Try again in a minute.'), IntegrationFailed.CONFLICT, status);
        }
        if (code === 'InvalidSnapshot.InUse') {
            return new IntegrationFailed(this.t('An AMI uses this snapshot, so AWS won’t delete it. Deregister the AMI first.'), IntegrationFailed.CONFLICT, status);
        }
        if (code.endsWith('.NotFound') || ['ParameterNotFound', 'NotFoundException', 'LoadBalancerNotFound', 'TargetGroupNotFound', 'ListenerNotFound'].includes(code)) {
            return new IntegrationFailed(this.t('AWS can’t find it. It may have been deleted there.'), IntegrationFailed.NOT_FOUND, status);
        }

        return null;
    }

    protected override retryable(e: Error | null | undefined, _method: string | null): boolean {
        if (!(e instanceof RequestException)) return this.call.retry && e instanceof ConnectionException;
        const status = e.response.status();
        if (status === 429 || THROTTLED.includes(AwsClient.errorCode(e.response) ?? '')) return true;

        return this.call.retry && status >= 500;
    }

    private async query(service: string, region: string, action: string, version: string, params: Row, retry: boolean): Promise<Json> {
        region = this.checked(region);
        const fields = AwsClient.flatten({ Action: action, Version: version, ...params });
        const call: Call = {
            service,
            region,
            url: 'https://' + service + '.' + region + '.amazonaws.com',
            body: Object.entries(fields)
                .map(([key, value]) => AwsSigner.encode(key) + '=' + AwsSigner.encode(value))
                .join('&'),
            type: 'application/x-www-form-urlencoded; charset=utf-8',
            accept: 'text/xml',
            target: null,
            json: false,
            retry,
        };

        return this.calls.run(call, () => this.send('POST', '', {}));
    }

    private async json(service: string, region: string, url: string, target: string, body: Row): Promise<Json> {
        const call: Call = {
            service,
            region: this.checked(region),
            url,
            // json_encode(..., JSON_UNESCAPED_SLASHES): non-ASCII still goes out as \uXXXX.
            body: JSON.stringify(body).replace(/[\u0080-\uffff]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')),
            type: 'application/x-amz-json-1.1',
            accept: 'application/json',
            target,
            json: true,
            retry: true,
        };

        return this.calls.run(call, () => this.send('POST', '', {}));
    }

    private checked(region: string): string {
        if (!AwsRegions.valid(region)) throw new IntegrationFailed(this.t('That isn’t an AWS region.'));

        return region;
    }

    private static xmlError(response: Response): Row {
        const body = AwsClient.xml(response.body());
        const error = dig(body, 'Errors', 'Error') ?? body.Error ?? {};

        return isArrayValue(error) ? error : {};
    }

    private static node(element: XmlElement): unknown {
        const children = element.children;
        if (children.length === 0) return element.text.trim();
        const listed = children.filter((child) => child.name === 'item' || child.name === 'member');
        if (listed.length === children.length) return children.map((child) => AwsClient.node(child));
        const out: Row = {};
        for (const child of children) {
            if (out[child.name] === undefined || out[child.name] === null) out[child.name] = AwsClient.node(child);
        }

        return out;
    }
}

/** $response->json(): null when the body isn't JSON. */
function safeJson(response: Response): unknown {
    try {
        return JSON.parse(response.body());
    } catch {
        return null;
    }
}

interface XmlElement {
    /** the local name, without a namespace prefix */
    name: string;
    children: XmlElement[];
    /** all the text inside it, like DOM's textContent */
    text: string;
}

const ENTITIES: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

function decodeEntities(text: string): string {
    return text.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (whole, ref: string) => {
        if (ref.startsWith('#x')) return String.fromCodePoint(parseInt(ref.slice(2), 16));
        if (ref.startsWith('#')) return String.fromCodePoint(parseInt(ref.slice(1), 10));
        return ENTITIES[ref] ?? whole;
    });
}

/**
 * A small XML reader for AWS's answers (DOMDocument::loadXML with LIBXML_NOCDATA): elements,
 * text, CDATA, comments and processing instructions. Null when it isn't well formed.
 */
function parseXml(source: string): XmlElement | null {
    let i = 0;
    const stack: XmlElement[] = [];
    let root: XmlElement | null = null;

    const addText = (text: string) => {
        for (const element of stack) element.text += text;
    };

    while (i < source.length) {
        const lt = source.indexOf('<', i);
        if (lt === -1) {
            if (stack.length > 0) addText(decodeEntities(source.slice(i)));
            else if (source.slice(i).trim() !== '') return null;
            break;
        }
        if (lt > i) {
            const text = source.slice(i, lt);
            if (stack.length > 0) addText(decodeEntities(text));
            else if (text.trim() !== '') return null;
        }
        if (source.startsWith('<?', lt)) {
            const end = source.indexOf('?>', lt);
            if (end === -1) return null;
            i = end + 2;
        } else if (source.startsWith('<!--', lt)) {
            const end = source.indexOf('-->', lt);
            if (end === -1) return null;
            i = end + 3;
        } else if (source.startsWith('<![CDATA[', lt)) {
            const end = source.indexOf(']]>', lt);
            if (end === -1 || stack.length === 0) return null;
            addText(source.slice(lt + 9, end));
            i = end + 3;
        } else if (source.startsWith('<!', lt)) {
            const end = source.indexOf('>', lt);
            if (end === -1) return null;
            i = end + 1;
        } else if (source.startsWith('</', lt)) {
            const end = source.indexOf('>', lt);
            if (end === -1) return null;
            const name = localName(source.slice(lt + 2, end).trim());
            const open = stack.pop();
            if (open === undefined || open.name !== name) return null;
            i = end + 1;
        } else {
            const end = tagEnd(source, lt);
            if (end === -1) return null;
            let inner = source.slice(lt + 1, end);
            const selfClosing = inner.endsWith('/');
            if (selfClosing) inner = inner.slice(0, -1);
            const match = /^\s*([^\s/>]+)/.exec(inner);
            if (match === null) return null;
            const element: XmlElement = { name: localName(match[1]), children: [], text: '' };
            if (stack.length > 0) stack[stack.length - 1].children.push(element);
            else if (root === null) root = element;
            else return null;
            if (!selfClosing) stack.push(element);
            i = end + 1;
        }
    }

    return stack.length === 0 ? root : null;
}

/** The `>` that ends a start tag, skipping quoted attribute values. */
function tagEnd(source: string, from: number): number {
    let quote: string | null = null;
    for (let i = from + 1; i < source.length; i++) {
        const c = source[i];
        if (quote !== null) {
            if (c === quote) quote = null;
        } else if (c === '"' || c === "'") {
            quote = c;
        } else if (c === '>') {
            return i;
        }
    }

    return -1;
}

function localName(qualified: string): string {
    const colon = qualified.indexOf(':');

    return colon === -1 ? qualified : qualified.slice(colon + 1);
}
