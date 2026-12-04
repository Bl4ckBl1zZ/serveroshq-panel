/**
 * App\Support\Integrations\Storage\StoresBackups: a storage provider ServerOS sets backups
 * up in: it makes a private bucket, a key that can only write there and the lifecycle
 * rules, and reads back how much is stored. BackupStorage does the rest.
 *
 * Every method that reaches the provider throws IntegrationFailed when it doesn't work.
 */
import type { Integration } from '@/server/models/Integration';
import type { IntegrationBucket } from '@/server/models/IntegrationBucket';
import type { Provider } from '../Provider';
import type { BucketKey } from './BucketKey';
import type { MadeBucket } from './MadeBucket';
import type { NewBucket } from './NewBucket';

export interface BucketOption {
    key: string;
    label: string;
    help: string | null;
    options: { value: string; label: string }[];
}

export interface StoresBackups {
    /** The buckets the account already has. */
    bucketNames(integration: Integration, bucket: NewBucket): Promise<string[]>;

    /** Makes a private bucket with the lifecycle rules for bucket.keepDays. A name someone else has throws IntegrationFailed with reason CONFLICT. */
    createBucket(integration: Integration, bucket: NewBucket): Promise<MadeBucket>;

    /** Anything the bucket needs once it exists (R2's lifecycle rules). Safe to run again. */
    prepare(integration: Integration, bucket: IntegrationBucket): Promise<void>;

    /** A key that can only write to the bucket, or null when this account can't make one (then someone pastes one, and keysHelp() says how). */
    createKey(integration: Integration, bucket: IntegrationBucket): Promise<BucketKey | null>;

    deleteKey(integration: Integration, bucket: IntegrationBucket): Promise<void>;

    setRetention(integration: Integration, bucket: IntegrationBucket): Promise<void>;

    bucketUsage(integration: Integration, bucket: IntegrationBucket): Promise<{ bytes: number; files: number; more: boolean }>;

    /** The provider's published storage price, in US dollars. */
    price(): { perGbMonth: number; label: string };

    /** Choices for a new bucket beyond the shared ones. */
    bucketOptions(): BucketOption[];

    /** What to do when the account can't make a key itself, or null when it always can. */
    keysHelp(integration: Integration, bucket: IntegrationBucket): string | null;

    pathStyle(): boolean;

    /** What the provider's own rules add to how long backups stay, for the bucket dialog. */
    keepNote(): string | null;

    /** What this account can't do for its buckets, for the Buckets tray. */
    notes(integration: Integration): string[];
}

/** $provider instanceof StoresBackups. */
export function storesBackups(provider: Provider | null): provider is Provider & StoresBackups {
    return provider !== null && provider.implements('StoresBackups');
}
