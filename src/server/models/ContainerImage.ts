/**
 * App\Models\ContainerImage (app/Models/ContainerImage.php), table `container_images`.
 *
 * A container on a machine and its image against the registry, kept by
 * App\Support\Images\ImageUpdates.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';
import type { BelongsTo } from '@/server/orm/relations';
import { Machine } from './Machine';

export interface ContainerImageAttributes {
    id: number;
    machine_id: number;
    /** the container's name */
    container: string;
    /** docker:<id>, which changes when it's recreated */
    service_key: string;
    /** the reference it was made from (postgres:16) */
    image: string;
    image_id: string | null;
    /** current, available, local or unknown */
    state: string;
    remote_digest: string | null;
    error: string | null;
    checked_at: Carbon | null;
    available_since: Carbon | null;
    scanned_at: Carbon | null;
    scan_job_id: string | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface ContainerImage extends ContainerImageAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class ContainerImage extends Model {
    static override table = 'container_images';
    static override phpClass = 'App\\Models\\ContainerImage';
    static override guarded = ['id'];
    static override casts = {
        checked_at: 'datetime',
        available_since: 'datetime',
        scanned_at: 'datetime',
    } as const;

    static readonly STATES = ['current', 'available', 'local', 'unknown'] as const;

    machine(): BelongsTo<Machine> {
        return this.belongsTo(Machine, 'machine_id', 'id');
    }
}
