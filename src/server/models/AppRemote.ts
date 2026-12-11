/**
 * App\Models\AppRemote (app/Models/AppRemote.php), table `app_remotes`.
 *
 * An app's copies on another machine of its project (AppNodes).
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';
import type { BelongsTo } from '@/server/orm/relations';
import { Machine } from './Machine';

export interface AppRemoteAttributes {
    id: number;
    /** the app's own machine, whose proxy serves it */
    machine_id: number;
    service: string;
    node_machine_id: number;
    commit: string | null;
    /** the entry's deploy or rollback job the copies are of */
    release_id: string | null;
    /** copies running there, as it last said */
    replicas: number;
    /** copies the step under way is for */
    target: number;
    /** what the app's proxy sends to */
    ports: number[] | null;
    /** started, not yet sent to */
    pending_ports: number[] | null;
    /** the version before, until it's retired */
    old_ports: number[] | null;
    state: string;
    /** the job the step waits on */
    job_id: string | null;
    /** the app's proxy hasn't yet said it stopped sending to ports taken off this row */
    proxy_owed: boolean;
    error: string | null;
    /** when its copies last failed or were lost */
    failed_at: Carbon | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface AppRemote extends AppRemoteAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class AppRemote extends Model {
    static override table = 'app_remotes';
    static override phpClass = 'App\\Models\\AppRemote';
    static override guarded = [];
    static override casts = {
        ports: 'array',
        pending_ports: 'array',
        old_ports: 'array',
        proxy_owed: 'boolean',
        failed_at: 'datetime',
    } as const;

    /** Steps that wait on a job or the network, and their order. */
    static readonly BUSY = ['starting', 'exposing', 'adding', 'draining', 'shrinking', 'removing', 'stopping', 'rolling', 'roll_exposing', 'roll_staged', 'swapping', 'unrouting', 'retiring', 'evicting', 'replacing'] as const;

    machine(): BelongsTo<Machine> {
        return this.belongsTo(Machine, 'machine_id', 'id');
    }

    node(): BelongsTo<Machine> {
        return this.belongsTo(Machine, 'node_machine_id', 'id');
    }

    busy(): boolean {
        return (AppRemote.BUSY as readonly string[]).includes(this.state);
    }

    /** The ports this copy serves on, as ints. */
    serving(): number[] {
        return (this.ports ?? []).map((p) => Math.trunc(Number(p)) || 0);
    }
}
