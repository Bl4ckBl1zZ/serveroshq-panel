/**
 * App\Models\IntegrationBucket (app/Models/IntegrationBucket.php), table `integration_buckets`.
 *
 * A bucket ServerOS made in a connected storage account for backups, with
 * the key it made that can only write there. The bucket and its files stay
 * at the provider whatever happens here; only the key ServerOS made is ever
 * deleted, and only when its destination goes or someone asks.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';
import type { BelongsTo } from '@/server/orm/relations';
import { BackupDestination } from './BackupDestination';
import { Integration } from './Integration';

export interface IntegrationBucketAttributes {
    id: number;
    integration_id: number;
    backup_destination_id: number | null;
    bucket: string;
    /** the provider's id for it (Backblaze B2) */
    bucket_id: string | null;
    /** the S3 endpoint host */
    endpoint: string;
    /** the S3 signing region */
    region: string | null;
    /** where the provider keeps it, as it says */
    location: string | null;
    /** R2's default or eu */
    jurisdiction: string | null;
    /** the key ServerOS made, never a key someone pasted */
    key_id: string | null;
    /** how to delete it: b2, account or user */
    key_kind: string | null;
    /** how long the provider keeps each backup, or null for always */
    keep_days: number | null;
    /** ready, needs_keys or failed */
    state: string;
    error: string | null;
    /** what to do once it's ready */
    pending: { machines?: number[]; schedule?: string; name?: string } | null;
    usage: { bytes?: number; files?: number; more?: boolean } | null;
    usage_error: string | null;
    usage_checked_at: Carbon | null;
    created_by: number | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface IntegrationBucket extends IntegrationBucketAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class IntegrationBucket extends Model {
    static override table = 'integration_buckets';
    static override phpClass = 'App\\Models\\IntegrationBucket';
    static override guarded = [];
    static override casts = {
        keep_days: 'integer',
        pending: 'array',
        usage: 'array',
        usage_checked_at: 'datetime',
    } as const;

    static readonly READY = 'ready';
    static readonly NEEDS_KEYS = 'needs_keys';
    static readonly FAILED = 'failed';

    integration(): BelongsTo<Integration> {
        return this.belongsTo(Integration, 'integration_id', 'id');
    }

    destination(): BelongsTo<BackupDestination> {
        return this.belongsTo(BackupDestination, 'backup_destination_id', 'id');
    }
}
