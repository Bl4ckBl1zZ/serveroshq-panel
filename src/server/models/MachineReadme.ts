/**
 * App\Models\MachineReadme (app/Models/MachineReadme.php), table `machine_readmes`.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';
import type { BelongsTo } from '@/server/orm/relations';
import { Machine } from './Machine';
import type { User } from './User';

export interface MachineReadmeAttributes {
    id: number;
    machine_id: number;
    /** writing or ready */
    state: string;
    facts_hash: string | null;
    sections: { intro?: string; wiring?: string; services?: Record<string, string> } | null;
    /** ai or panel */
    source: string | null;
    model: string | null;
    /** why the panel wrote it: no_model, quota, error or rejected */
    reason: string | null;
    requested_at: Carbon | null;
    generated_at: Carbon | null;
    /** when each person first saw it, by user id */
    seen_by: Record<string, string> | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface MachineReadme extends MachineReadmeAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class MachineReadme extends Model {
    static override table = 'machine_readmes';
    static override phpClass = 'App\\Models\\MachineReadme';
    static override guarded = ['id'];
    static override casts = {
        sections: 'array',
        seen_by: 'array',
        requested_at: 'immutable_datetime',
        generated_at: 'immutable_datetime',
    } as const;

    static readonly WRITING = 'writing';
    static readonly READY = 'ready';

    machine(): BelongsTo<Machine> {
        return this.belongsTo(Machine, 'machine_id', 'id');
    }

    seenBy(user: User): boolean {
        return Object.prototype.hasOwnProperty.call(this.seen_by ?? {}, String(user.id));
    }
}
