/**
 * App\Support\Integrations\Backblaze\B2Client (app/Support/Integrations/Backblaze/B2Client.php):
 * the B2 Native API v4. b2_authorize_account takes the key ID and application key as Basic
 * auth and answers with the API address and a token for the calls after it; the token lasts
 * a day, and a client is made per request, so it never runs out while in use.
 *
 *   await new B2Client(keyId, key).read('b2_list_buckets', { accountId });
 */
import type { Response } from '@/server/httpClient';
import { IntegrationFailed } from '../IntegrationFailed';
import { type Json, ProviderClient } from '../ProviderClient';
import { parseUrl } from '../php';

type Row = Record<string, unknown>;

const isRow = (value: unknown): value is Row => value !== null && typeof value === 'object' && !Array.isArray(value);
const values = (value: unknown): unknown[] => (Array.isArray(value) ? value : isRow(value) ? Object.values(value) : []);

export interface Authorized {
    accountId: string;
    apiUrl: string;
    token: string;
    s3ApiUrl: string;
    capabilities: string[];
    buckets: string[];
    namePrefix: string | null;
}

export class B2Client extends ProviderClient {
    static readonly URL = 'https://api.backblazeb2.com';

    private auth: Authorized | null = null;

    constructor(
        private readonly keyId: string,
        private readonly key: string,
    ) {
        super();
    }

    protected baseUrl(): string {
        return (this.auth?.apiUrl ?? B2Client.URL) + '/b2api/v4';
    }

    protected providerName(): string {
        return 'Backblaze';
    }

    protected headers(): Record<string, string> {
        return { Authorization: this.auth === null ? 'Basic ' + Buffer.from(this.keyId + ':' + this.key).toString('base64') : this.auth.token };
    }

    protected override providerMessage(response: Response): string | null {
        const message = response.json('message');

        return typeof message === 'string' ? message : null;
    }

    protected override failure(response: Response): IntegrationFailed | null {
        const raw = response.json('code');
        const code = raw === null || raw === undefined ? '' : String(raw);
        const status = response.status();

        if (this.auth === null && status === 401) {
            return IntegrationFailed.hint(this.t('Backblaze turned the key down. Check the key ID and the application key are copied in full and the key hasn’t been deleted.'), IntegrationFailed.CREDENTIALS, status);
        }
        if (code === 'bad_auth_token' || code === 'expired_auth_token') return IntegrationFailed.hint(this.t('Backblaze turned the key down. Check it hasn’t been deleted.'), IntegrationFailed.CREDENTIALS, status);
        if (code === 'unauthorized') {
            return new IntegrationFailed(this.t('Backblaze says this key isn’t allowed to do that. Use the master key, or a key for all buckets with listBuckets, writeBuckets, writeKeys, deleteKeys and listFiles.'), IntegrationFailed.PERMISSION, status);
        }
        if (code === 'duplicate_bucket_name') return new IntegrationFailed(this.t('That bucket name is taken at Backblaze.'), IntegrationFailed.CONFLICT, status);
        if (code === 'too_many_buckets') return new IntegrationFailed(this.t('This Backblaze account already has the most buckets it can (100). Delete one there first.'), IntegrationFailed.INVALID, status);
        if (code === 'transaction_cap_exceeded') {
            return new IntegrationFailed(this.t('Backblaze stopped this account’s calls for today because it reached its daily cap. Raise the cap in Caps & Alerts at Backblaze.'), IntegrationFailed.RATE_LIMITED, status);
        }

        return null;
    }

    /** Signs in and keeps what Backblaze said for the calls after it. */
    async authorize(): Promise<Authorized> {
        if (this.auth !== null) return this.auth;

        const body = await this.get('b2_authorize_account');
        const apiInfo = isRow(body.apiInfo) ? body.apiInfo : {};
        const storage = isRow(apiInfo.storageApi) ? apiInfo.storageApi : {};
        const allowed = isRow(storage.allowed) ? storage.allowed : {};
        if (typeof body.authorizationToken !== 'string' || typeof storage.apiUrl !== 'string') {
            throw new IntegrationFailed(this.t('Backblaze answered in a way ServerOS didn’t expect. Try again in a few minutes.'), IntegrationFailed.UNAVAILABLE);
        }

        this.auth = {
            accountId: String(body.accountId ?? ''),
            apiUrl: storage.apiUrl.replace(/\/+$/, ''),
            token: body.authorizationToken,
            s3ApiUrl: String(storage.s3ApiUrl ?? ''),
            capabilities: values(allowed.capabilities ?? []).filter((c): c is string => typeof c === 'string'),
            buckets: values(allowed.buckets ?? [])
                .map((bucket) => (isRow(bucket) ? String(bucket.name ?? bucket.id ?? '') : ''))
                .filter((name) => name !== '' && name !== '0'),
            namePrefix: typeof allowed.namePrefix === 'string' && allowed.namePrefix !== '' ? allowed.namePrefix : null,
        };

        return this.auth;
    }

    async accountId(): Promise<string> {
        return (await this.authorize()).accountId;
    }

    /** The S3 endpoint host, like s3.us-west-004.backblazeb2.com. */
    async s3Host(): Promise<string> {
        return String(parseUrl((await this.authorize()).s3ApiUrl)?.host ?? '').toLowerCase();
    }

    async region(): Promise<string> {
        const match = /^s3\.([a-z0-9-]+)\.backblazeb2\.com$/.exec(await this.s3Host());

        return match ? match[1] : '';
    }

    /** A read, sent as a GET with its fields in the query (so it's tried again when Backblaze is busy). */
    async read(operation: string, query: Record<string, string | number> = {}): Promise<Json> {
        await this.authorize();

        return this.get(operation, query);
    }

    async call(operation: string, body: Record<string, unknown>): Promise<Json> {
        await this.authorize();

        return this.post(operation, body);
    }
}
