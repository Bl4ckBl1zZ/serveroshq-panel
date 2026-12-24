/**
 * App\Support\Integrations\R2\R2Provider (app/Support/Integrations/R2/R2Provider.php):
 * Cloudflare R2 through the Cloudflare API, with a token that has Account › Workers R2
 * Storage › Edit. A connected Cloudflare account's token can be used instead of pasting one.
 * S3 credentials for a bucket are an API token scoped to it: its id is the access key and
 * the SHA-256 of its value the secret.
 */
import { config } from '@/server/laravel/config';
import { now } from '@/server/laravel/clock';
import { sha256 } from '@/server/laravel/hmac';
import type { Integration } from '@/server/models/Integration';
import { IntegrationBucket } from '@/server/models/IntegrationBucket';
import { numberFormat } from '@/server/support/Ai/php';
import { Capability } from '../Capability';
import { ConnectedAccount } from '../ConnectedAccount';
import { ConnectField } from '../ConnectField';
import type { HasAccountPage } from '../HasAccountPage';
import { IntegrationFailed } from '../IntegrationFailed';
import { Provider, type ProviderContract } from '../Provider';
import { mbSubstr } from '../php';
import { BackupStorage } from '../Storage/BackupStorage';
import { BucketKey } from '../Storage/BucketKey';
import { MadeBucket } from '../Storage/MadeBucket';
import type { NewBucket } from '../Storage/NewBucket';
import type { BucketOption, StoresBackups } from '../Storage/StoresBackups';
import { R2Client } from './R2Client';

type Row = Record<string, unknown>;

const isRow = (value: unknown): value is Row => value !== null && typeof value === 'object' && !Array.isArray(value);
const values = (value: unknown): unknown[] => (Array.isArray(value) ? value : isRow(value) ? Object.values(value) : []);

export class R2Provider extends Provider implements HasAccountPage, StoresBackups {
    override readonly contracts: readonly ProviderContract[] = ['HasAccountPage', 'StoresBackups'];

    /** "Object Read & Write" in the R2 dashboard: read, write and list objects in the buckets it names. */
    static readonly KEY_PERMISSION = 'Workers R2 Storage Bucket Item Write';

    static readonly LOCATIONS = ['wnam', 'enam', 'weur', 'eeur', 'apac', 'oc'];

    static readonly JURISDICTIONS = ['default', 'eu'];

    private static readonly ABORT_UPLOADS_DAYS = 7;

    private static readonly ACCOUNTS_TRIED = 10;

    key(): string {
        return 'r2';
    }

    name(): string {
        return 'Cloudflare R2';
    }

    fields(): ConnectField[] {
        return [
            new ConnectField({
                key: 'token',
                label: Provider.t('API token'),
                help: Provider.t('In Cloudflare, create a custom token with Account › Workers R2 Storage › Edit. Add Account › Account API Tokens › Edit so ServerOS can make a key for just the backup bucket, and Account › Account Analytics › Read to see how much is stored.'),
                link: 'https://dash.cloudflare.com/profile/api-tokens',
                linkLabel: Provider.t('Open Cloudflare API tokens'),
                placeholder: Provider.t('Paste the token'),
                rules: ['required', 'string', 'min:20', 'max:200', 'regex:/^\\S+$/'],
            }),
            new ConnectField({
                key: 'account_id',
                label: Provider.t('Account ID'),
                secret: false,
                help: Provider.t('Optional when the token reaches one account. It’s on the R2 overview page.'),
                placeholder: Provider.t('Optional'),
                rules: ['nullable', 'string', 'regex:/^[a-f0-9]{32}$/'],
            }),
        ];
    }

    capabilities(): Capability[] {
        return [Capability.BackupStorage];
    }

    override describe(capability: Capability): string {
        return capability === Capability.BackupStorage
            ? Provider.t('Makes a private R2 bucket for your backups with a key for just that bucket, deletes old backups when you choose, and shows how much is stored with an estimate of the cost.')
            : super.describe(capability);
    }

    override reusesTokenOf(): string {
        return 'cloudflare';
    }

    override async reusedCredentials(other: Integration): Promise<Record<string, string>> {
        return { token: other.credential('token') };
    }

    async verify(credentials: Record<string, string>): Promise<ConnectedAccount> {
        const client = new R2Client(credentials.token ?? '');
        const wanted = String(credentials.account_id ?? '')
            .trim()
            .toLowerCase();
        const accounts: Record<string, string> = {};
        let listed: Row[];
        try {
            listed = await client.all('accounts');
        } catch (e) {
            if (e instanceof IntegrationFailed && e.reason === IntegrationFailed.PERMISSION) {
                throw new IntegrationFailed(Provider.t('Cloudflare turned the token down. Check it’s copied in full and hasn’t been deleted.'), IntegrationFailed.CREDENTIALS, e.status);
            }
            throw e;
        }
        for (const account of listed) {
            if (typeof account.id === 'string') {
                accounts[account.id] = typeof account.name === 'string' ? account.name : account.id;
            }
        }

        let id: string;
        if (wanted !== '') {
            if (Object.keys(accounts).length > 0 && !(wanted in accounts)) {
                throw new IntegrationFailed(Provider.t('This token can’t reach that account. Check the account ID.'), IntegrationFailed.NOT_FOUND, null, 'account_id');
            }
            await client.get(`accounts/${wanted}/r2/buckets`, { per_page: 1 });
            id = wanted;
        } else {
            id = await this.pickAccount(client, accounts);
        }

        const settled: Record<string, string> = wanted === '' ? { account_id: id } : {};

        return new ConnectedAccount(accounts[id] ?? 'Cloudflare R2', { account: accounts[id] ?? null, account_id: id }, settled);
    }

    private async pickAccount(client: R2Client, accounts: Record<string, string>): Promise<string> {
        if (Object.keys(accounts).length === 0) {
            throw new IntegrationFailed(Provider.t('Fill in the account ID. This token can’t list its accounts.'), IntegrationFailed.INVALID, null, 'account_id');
        }
        const usable: string[] = [];
        let last: IntegrationFailed | null = null;
        for (const id of Object.keys(accounts).slice(0, R2Provider.ACCOUNTS_TRIED)) {
            try {
                await client.get(`accounts/${id}/r2/buckets`, { per_page: 1 });
                usable.push(id);
            } catch (e) {
                if (!(e instanceof IntegrationFailed)) throw e;
                if (e.refusedCredentials()) throw e;
                last = e;
            }
        }

        if (usable.length === 1) return usable[0];
        if (usable.length === 0) {
            throw last ?? IntegrationFailed.hint(Provider.t('Cloudflare says this token isn’t allowed to do that. Give it Account › Workers R2 Storage › Edit.'), IntegrationFailed.PERMISSION);
        }

        throw new IntegrationFailed(
            Provider.t('This token reaches R2 in :accounts. Fill in the account ID to pick one.', { accounts: usable.map((id) => accounts[id]).join(', ') }),
            IntegrationFailed.INVALID,
            null,
            'account_id',
        );
    }

    override async summary(integration: Integration): Promise<string> {
        return BackupStorage.summary(integration);
    }

    override async facts(integration: Integration): Promise<{ label: string; value: string }[]> {
        const account = integration.meta?.account;
        const facts: { label: string; value: string }[] = [];
        if (typeof account === 'string') facts.push({ label: Provider.t('Account'), value: account });
        facts.push({ label: Provider.t('Buckets ServerOS made'), value: String(await IntegrationBucket.query().where('integration_id', integration.id).count()) });

        return facts;
    }

    override async usage(integration: Integration): Promise<string[]> {
        return BackupStorage.usageLines(integration);
    }

    override async dependents(integration: Integration): Promise<string[]> {
        return BackupStorage.dependents(integration);
    }

    async accountPage(integration: Integration): Promise<Record<string, unknown>> {
        return BackupStorage.make().props(integration, this);
    }

    override async disconnectChoices(integration: Integration): Promise<{ key: string; label: string; detail: string }[]> {
        return BackupStorage.disconnectChoices(integration, this);
    }

    override async disconnectWith(integration: Integration, chosen: string[]): Promise<string | null> {
        return BackupStorage.make().disconnect(integration, this, chosen);
    }

    async bucketNames(integration: Integration, bucket: NewBucket): Promise<string[]> {
        const names: string[] = [];
        const account = R2Provider.account(integration);
        const body = await this.client(integration).inJurisdiction('GET', `accounts/${account}/r2/buckets`, bucket.jurisdiction, null, { name_contains: bucket.name, per_page: 1000 });
        const result = isRow(body.result) ? body.result : {};
        for (const found of values(result.buckets ?? [])) {
            if (isRow(found) && typeof found.name === 'string') names.push(found.name);
        }

        return names;
    }

    async createBucket(integration: Integration, bucket: NewBucket): Promise<MadeBucket> {
        const account = R2Provider.account(integration);
        const request: Record<string, unknown> = { name: bucket.name };
        if (bucket.location) request.locationHint = bucket.location;
        request.storageClass = 'Standard';
        const body = await this.client(integration).inJurisdiction('POST', `accounts/${account}/r2/buckets`, bucket.jurisdiction, request);
        const made = isRow(body.result) ? body.result : {};
        const jurisdiction = typeof made.jurisdiction === 'string' ? made.jurisdiction : bucket.jurisdiction;

        return new MadeBucket(String(made.name ?? bucket.name), R2Provider.endpoint(account, jurisdiction), 'auto', null, typeof made.location === 'string' ? made.location : bucket.location, jurisdiction);
    }

    async prepare(integration: Integration, bucket: IntegrationBucket): Promise<void> {
        await this.setRetention(integration, bucket);
    }

    async createKey(integration: Integration, bucket: IntegrationBucket): Promise<BucketKey | null> {
        const client = this.client(integration);
        const account = R2Provider.account(integration);
        const resource = 'com.cloudflare.edge.r2.bucket.' + account + '_' + (bucket.jurisdiction ?? 'default') + '_' + bucket.bucket;
        const name = mbSubstr('ServerOS backups ' + bucket.bucket, 0, 120);

        for (const [kind, path] of [
            ['account', `accounts/${account}/tokens`],
            ['user', 'user/tokens'],
        ] as const) {
            let token: Row;
            try {
                const group = await this.permissionGroup(client, path);
                if (group === null) continue;
                const body = await client.post(path, {
                    name,
                    policies: [{ effect: 'allow', resources: { [resource]: '*' }, permission_groups: [{ id: group }] }],
                });
                token = isRow(body.result) ? body.result : {};
            } catch (e) {
                if (e instanceof IntegrationFailed && e.reason === IntegrationFailed.PERMISSION) continue;
                throw e;
            }
            if (typeof token.id !== 'string' || typeof token.value !== 'string') {
                throw new IntegrationFailed(Provider.t('Cloudflare made the token but didn’t send it back. Try again.'), IntegrationFailed.UNAVAILABLE);
            }

            return new BucketKey(token.id, token.id, sha256(token.value), kind);
        }

        return null;
    }

    private async permissionGroup(client: R2Client, tokens: string): Promise<string | null> {
        const body = await client.get(tokens + '/permission_groups', { name: R2Provider.KEY_PERMISSION });
        for (const group of values(body.result ?? [])) {
            if (isRow(group) && group.name === R2Provider.KEY_PERMISSION && typeof group.id === 'string') return group.id;
        }

        return null;
    }

    async deleteKey(integration: Integration, bucket: IntegrationBucket): Promise<void> {
        const path = bucket.key_kind === 'user' ? 'user/tokens/' + bucket.key_id : 'accounts/' + R2Provider.account(integration) + '/tokens/' + bucket.key_id;
        try {
            await this.client(integration).delete(path);
        } catch (e) {
            if (!(e instanceof IntegrationFailed) || e.reason !== IntegrationFailed.NOT_FOUND) throw e;
        }
    }

    async setRetention(integration: Integration, bucket: IntegrationBucket): Promise<void> {
        const rules: Row[] = [
            {
                id: 'serveros-abort-uploads',
                enabled: true,
                conditions: { prefix: '' },
                abortMultipartUploadsTransition: { condition: { type: 'Age', maxAge: R2Provider.ABORT_UPLOADS_DAYS * 86400 } },
            },
        ];
        if (bucket.keep_days !== null) {
            rules.push({
                id: 'serveros-keep',
                enabled: true,
                conditions: { prefix: '' },
                deleteObjectsTransition: { condition: { type: 'Age', maxAge: bucket.keep_days * 86400 } },
            });
        }

        const account = R2Provider.account(integration);
        await this.client(integration).inJurisdiction('PUT', `accounts/${account}/r2/buckets/${bucket.bucket}/lifecycle`, bucket.jurisdiction, { rules });
    }

    async bucketUsage(integration: Integration, bucket: IntegrationBucket): Promise<{ bytes: number; files: number; more: boolean }> {
        const data = await this.client(integration).graphql(
            `query R2Storage($accountTag: string!, $bucketName: string!, $start: Time!, $end: Time!) {
  viewer {
    accounts(filter: { accountTag: $accountTag }) {
      r2StorageAdaptiveGroups(limit: 1, filter: { bucketName: $bucketName, datetime_geq: $start, datetime_leq: $end }, orderBy: [datetime_DESC]) {
        max { objectCount payloadSize metadataSize }
      }
    }
  }
}`,
            {
                accountTag: R2Provider.account(integration),
                bucketName: bucket.jurisdiction === null || bucket.jurisdiction === 'default' ? bucket.bucket : bucket.jurisdiction + '_' + bucket.bucket,
                start: now().subDays(2).toIso8601ZuluString(),
                end: now().toIso8601ZuluString(),
            },
        );
        const viewer = isRow(data.viewer) ? data.viewer : {};
        const account = values(viewer.accounts)[0];
        const group = isRow(account) ? values(account.r2StorageAdaptiveGroups)[0] : null;
        const max = isRow(group) && isRow(group.max) ? group.max : {};

        return {
            bytes: Math.trunc(Number(max.payloadSize ?? 0)) + Math.trunc(Number(max.metadataSize ?? 0)),
            files: Math.trunc(Number(max.objectCount ?? 0)),
            more: false,
        };
    }

    price(): { perGbMonth: number; label: string } {
        const perGb = Number(config('services.r2.price_per_gb_month', 0.015));

        return { perGbMonth: perGb, label: Provider.t('$:price per GB a month', { price: numberFormat(perGb, 4).replace(/0+$/, '').replace(/\.$/, '') }) };
    }

    bucketOptions(): BucketOption[] {
        return [
            {
                key: 'location',
                label: Provider.t('Location'),
                help: Provider.t('Where R2 keeps the bucket. Automatic picks a place near the first upload.'),
                options: [
                    { value: '', label: Provider.t('Automatic') },
                    { value: 'weur', label: Provider.t('Western Europe') },
                    { value: 'eeur', label: Provider.t('Eastern Europe') },
                    { value: 'wnam', label: Provider.t('Western North America') },
                    { value: 'enam', label: Provider.t('Eastern North America') },
                    { value: 'apac', label: Provider.t('Asia-Pacific') },
                    { value: 'oc', label: Provider.t('Oceania') },
                ],
            },
            {
                key: 'jurisdiction',
                label: Provider.t('Jurisdiction'),
                help: Provider.t('An EU bucket keeps its data in the European Union.'),
                options: [
                    { value: 'default', label: Provider.t('Anywhere') },
                    { value: 'eu', label: Provider.t('European Union') },
                ],
            },
        ];
    }

    keysHelp(_integration: Integration, bucket: IntegrationBucket): string {
        return Provider.t(
            'This token can’t make API tokens, so ServerOS can’t make a key for just :bucket. In Cloudflare, open R2 › Manage API tokens, create an Account API token with Object Read & Write for :bucket, and paste its Access Key ID and Secret Access Key here. Or give this token Account › Account API Tokens › Edit and try again.',
            { bucket: bucket.bucket },
        );
    }

    pathStyle(): boolean {
        return true;
    }

    keepNote(): string | null {
        return null;
    }

    notes(_integration: Integration): string[] {
        return [];
    }

    client(integration: Integration): R2Client {
        return new R2Client(integration.credential('token'));
    }

    static account(integration: Integration): string {
        return integration.credential('account_id');
    }

    static endpoint(account: string, jurisdiction: string | null): string {
        return jurisdiction === null || jurisdiction === '' || jurisdiction === 'default' ? `${account}.r2.cloudflarestorage.com` : `${account}.${jurisdiction}.r2.cloudflarestorage.com`;
    }
}
