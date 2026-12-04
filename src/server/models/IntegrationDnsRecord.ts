/**
 * App\Models\IntegrationDnsRecord (app/Models/IntegrationDnsRecord.php), table `integration_dns_records`.
 *
 * A DNS record ServerOS keeps pointed at an app's machine, in a zone of a
 * connected DNS account. Only records it made itself (created_record) are
 * ever deleted there; one it found already pointing the right way, or took
 * over, is left in place when the app lets go of it.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';
import type { BelongsTo } from '@/server/orm/relations';
import { Integration } from './Integration';
import { Machine } from './Machine';

export interface IntegrationDnsRecordAttributes {
    id: number;
    integration_id: number;
    machine_id: number;
    /** the app's name on the machine */
    service: string;
    zone_id: string;
    zone_name: string;
    /** the record's name, like shop.example.com or *.example.com */
    hostname: string;
    /** the provider's id, once the record exists */
    record_id: string | null;
    /** A, AAAA or CNAME */
    type: string | null;
    /** where it points */
    content: string | null;
    proxied: boolean;
    /** whether ServerOS made it (and so may delete it) */
    created_record: boolean;
    /** pending, active or failed */
    status: string;
    error: string | null;
    /** something that still needs a hand at the provider, while the record itself is right */
    warning: string | null;
    synced_at: Carbon | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface IntegrationDnsRecord extends IntegrationDnsRecordAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class IntegrationDnsRecord extends Model {
    static override table = 'integration_dns_records';
    static override phpClass = 'App\\Models\\IntegrationDnsRecord';
    static override guarded = [];
    static override casts = {
        proxied: 'boolean',
        created_record: 'boolean',
        synced_at: 'datetime',
    } as const;

    static readonly PENDING = 'pending';
    static readonly ACTIVE = 'active';
    static readonly FAILED = 'failed';

    integration(): BelongsTo<Integration> {
        return this.belongsTo(Integration, 'integration_id', 'id');
    }

    machine(): BelongsTo<Machine> {
        return this.belongsTo(Machine, 'machine_id', 'id');
    }
}
