/**
 * App\Support\Integrations\Backblaze\BackblazeProvider (app/Support/Integrations/Backblaze/BackblazeProvider.php):
 * Backblaze B2 for backups: a private bucket, a key that can only write there, and how much
 * is stored, through the B2 Native API.
 */
import { config } from '@/server/laravel/config';
import type { Integration } from '@/server/models/Integration';
import { IntegrationBucket } from '@/server/models/IntegrationBucket';
import { numberFormat } from '@/server/support/Ai/php';
import { Capability } from '../Capability';
import { ConnectedAccount } from '../ConnectedAccount';
import { ConnectField } from '../ConnectField';
import type { HasAccountPage } from '../HasAccountPage';
import { IntegrationFailed } from '../IntegrationFailed';
import { Provider, type ProviderContract } from '../Provider';
import { BackupStorage } from '../Storage/BackupStorage';
import { BucketKey } from '../Storage/BucketKey';
import { MadeBucket } from '../Storage/MadeBucket';
import type { NewBucket } from '../Storage/NewBucket';
import type { BucketOption, StoresBackups } from '../Storage/StoresBackups';
import { B2Client } from './B2Client';

type Row = Record<string, unknown>;

const isRow = (value: unknown): value is Row => value !== null && typeof value === 'object' && !Array.isArray(value);
const values = (value: unknown): unknown[] => (Array.isArray(value) ? value : isRow(value) ? Object.values(value) : []);
const isScalar = (value: unknown): value is string | number | boolean => ['string', 'number', 'boolean'].includes(typeof value);

export class BackblazeProvider extends Provider implements HasAccountPage, StoresBackups {
    override readonly contracts: readonly ProviderContract[] = ['HasAccountPage', 'StoresBackups'];

    /** What the account key needs: to find a free name, make the bucket and make its key. */
    static readonly REQUIRED = ['listBuckets', 'writeBuckets', 'writeKeys'];

    /** What the account key should have: to delete the keys ServerOS made, and to read how much is stored. */
    static readonly OPTIONAL = ['deleteKeys', 'listFiles'];

    /** The daemon only uploads (S3 PutObject), so the bucket's key can only write files. */
    static readonly KEY_CAPABILITIES = ['writeFiles'];

    private static readonly USAGE_PAGES = 20;

    key(): string {
        return 'backblaze';
    }

    name(): string {
        return 'Backblaze B2';
    }

    fields(): ConnectField[] {
        return [
            new ConnectField({
                key: 'key_id',
                label: Provider.t('Key ID'),
                secret: false,
                help: null,
                link: 'https://secure.backblaze.com/app_keys.htm',
                linkLabel: Provider.t('Open Backblaze application keys'),
                placeholder: Provider.t('Paste the key ID'),
                rules: ['required', 'string', 'min:12', 'max:64', 'regex:/^[A-Za-z0-9]+$/'],
            }),
            new ConnectField({
                key: 'application_key',
                label: Provider.t('Application key'),
                help: Provider.t('In Backblaze, open Application Keys and use the master key, or add a key with access to all buckets and Read and Write. ServerOS makes a separate key for each bucket it sets up, which can only write to that bucket.'),
                placeholder: Provider.t('Paste the application key'),
                rules: ['required', 'string', 'min:20', 'max:100', 'regex:/^\\S+$/'],
            }),
        ];
    }

    capabilities(): Capability[] {
        return [Capability.BackupStorage];
    }

    override describe(capability: Capability): string {
        return capability === Capability.BackupStorage
            ? Provider.t('Makes a private bucket for your backups with a key that can only write there, keeps only the latest version of each file, and shows how much is stored with an estimate of the cost.')
            : super.describe(capability);
    }

    async verify(credentials: Record<string, string>): Promise<ConnectedAccount> {
        const client = new B2Client(credentials.key_id ?? '', credentials.application_key ?? '');
        const auth = await client.authorize();

        if (auth.buckets.length > 0 || auth.namePrefix !== null) {
            throw new IntegrationFailed(
                Provider.t('This key only reaches :buckets. Use the master key or a key for all buckets, so ServerOS can make a bucket for backups.', { buckets: auth.buckets.join(', ') || Provider.t('part of a bucket') }),
                IntegrationFailed.PERMISSION,
                null,
                'application_key',
            );
        }
        const missing = missingFrom(BackblazeProvider.REQUIRED, auth.capabilities);
        if (missing.length > 0) {
            throw new IntegrationFailed(
                Provider.t('This key can’t :what. Use the master key, or a key with Read and Write for all buckets.', { what: missing.join(', ') }),
                IntegrationFailed.PERMISSION,
                null,
                'application_key',
            );
        }

        return new ConnectedAccount('Backblaze B2', {
            account_id: auth.accountId,
            region: await client.region(),
            missing: missingFrom(BackblazeProvider.OPTIONAL, auth.capabilities).join(','),
        });
    }

    override multipleAccounts(): boolean {
        return true;
    }

    override async summary(integration: Integration): Promise<string> {
        return BackupStorage.summary(integration);
    }

    override async facts(integration: Integration): Promise<{ label: string; value: string }[]> {
        const region = integration.meta?.region;
        const facts: { label: string; value: string }[] = [];
        if (typeof region === 'string' && region !== '') facts.push({ label: Provider.t('Region'), value: region });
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

    async bucketNames(integration: Integration, _bucket: NewBucket): Promise<string[]> {
        const client = this.client(integration);
        const names: string[] = [];
        const body = await client.read('b2_list_buckets', { accountId: await client.accountId() });
        for (const found of values(body.buckets ?? [])) {
            if (isRow(found) && typeof found.bucketName === 'string') names.push(found.bucketName);
        }

        return names;
    }

    async createBucket(integration: Integration, bucket: NewBucket): Promise<MadeBucket> {
        const client = this.client(integration);
        const made = await client.call('b2_create_bucket', {
            accountId: await client.accountId(),
            bucketName: bucket.name,
            bucketType: 'allPrivate',
            bucketInfo: { 'managed-by': 'ServerOS' },
            lifecycleRules: BackblazeProvider.lifecycle(bucket.keepDays),
        });
        const region = await client.region();

        return new MadeBucket(String(made.bucketName ?? bucket.name), await client.s3Host(), region, isScalar(made.bucketId) ? String(made.bucketId) : null, region);
    }

    async prepare(_integration: Integration, _bucket: IntegrationBucket): Promise<void> {}

    async createKey(integration: Integration, bucket: IntegrationBucket): Promise<BucketKey> {
        const client = this.client(integration);
        const key = await client.call('b2_create_key', {
            accountId: await client.accountId(),
            capabilities: BackblazeProvider.KEY_CAPABILITIES,
            keyName: ('serveros-' + bucket.bucket).slice(0, 100),
            bucketIds: [String(bucket.bucket_id ?? '')],
        });
        if (typeof key.applicationKeyId !== 'string' || typeof key.applicationKey !== 'string') {
            throw new IntegrationFailed(Provider.t('Backblaze made the key but didn’t send it back. Try again.'), IntegrationFailed.UNAVAILABLE);
        }

        return new BucketKey(key.applicationKeyId, key.applicationKeyId, key.applicationKey, 'b2');
    }

    async deleteKey(integration: Integration, bucket: IntegrationBucket): Promise<void> {
        try {
            await this.client(integration).call('b2_delete_key', { applicationKeyId: String(bucket.key_id ?? '') });
        } catch (e) {
            if (!(e instanceof IntegrationFailed) || ![400, 404].includes(e.status ?? 0) || e.reason === IntegrationFailed.PERMISSION) throw e;
        }
    }

    async setRetention(integration: Integration, bucket: IntegrationBucket): Promise<void> {
        const client = this.client(integration);
        await client.call('b2_update_bucket', {
            accountId: await client.accountId(),
            bucketId: String(bucket.bucket_id ?? ''),
            lifecycleRules: BackblazeProvider.lifecycle(bucket.keep_days),
        });
    }

    async bucketUsage(integration: Integration, bucket: IntegrationBucket): Promise<{ bytes: number; files: number; more: boolean }> {
        const client = this.client(integration);
        let bytes = 0;
        let files = 0;
        let start: { name: string; id: string | null } | null = null;

        for (let page = 0; page < BackblazeProvider.USAGE_PAGES; page++) {
            const query: Record<string, string | number> = { bucketId: String(bucket.bucket_id ?? ''), maxFileCount: 1000 };
            if (start !== null) {
                query.startFileName = start.name;
                if (start.id !== null) query.startFileId = start.id;
            }
            const body = await client.read('b2_list_file_versions', query);
            for (const file of values(body.files ?? [])) {
                if (isRow(file) && file.action === 'upload') {
                    bytes += Math.trunc(Number(file.contentLength ?? 0));
                    files++;
                }
            }
            start = typeof body.nextFileName === 'string' ? { name: body.nextFileName, id: typeof body.nextFileId === 'string' ? body.nextFileId : null } : null;
            if (start === null) return { bytes, files, more: false };
        }

        return { bytes, files, more: true };
    }

    price(): { perGbMonth: number; label: string } {
        const perTb = Number(config('services.backblaze.price_per_tb_month', 6.95));

        return { perGbMonth: perTb / 1000, label: Provider.t('$:price per TB a month', { price: numberFormat(perTb, 2) }) };
    }

    bucketOptions(): BucketOption[] {
        return [];
    }

    keysHelp(_integration: Integration, _bucket: IntegrationBucket): string | null {
        return null;
    }

    pathStyle(): boolean {
        return false;
    }

    keepNote(): string {
        return Provider.t('Backblaze keeps only the latest version of each file: an older one is deleted a day after a newer one replaces it.');
    }

    notes(integration: Integration): string[] {
        const missing = String(integration.meta?.missing ?? '')
            .split(',')
            .filter((m) => m !== '' && m !== '0');
        const notes: string[] = [];
        if (missing.includes('listFiles')) notes.push(Provider.t('This key can’t list files, so ServerOS can’t show how much is stored. Give it listFiles to see it.'));
        if (missing.includes('deleteKeys')) notes.push(Provider.t('This key can’t delete keys, so the keys ServerOS makes stay at Backblaze when a destination goes. Give it deleteKeys to have them deleted.'));

        return notes;
    }

    client(integration: Integration): B2Client {
        return new B2Client(integration.credential('key_id'), integration.credential('application_key'));
    }

    /**
     * Keeps only the latest version of each file (an older one is hidden and deleted a day
     * later), and with `days` hides each file that many days after it was uploaded, so it's
     * gone a day after that.
     */
    static lifecycle(days: number | null): { fileNamePrefix: string; daysFromUploadingToHiding: number | null; daysFromHidingToDeleting: number }[] {
        return [{ fileNamePrefix: '', daysFromUploadingToHiding: days, daysFromHidingToDeleting: 1 }];
    }
}

/** array_values(array_diff($wanted, $has)). */
function missingFrom(wanted: readonly string[], has: string[]): string[] {
    return wanted.filter((capability) => !has.includes(capability));
}
