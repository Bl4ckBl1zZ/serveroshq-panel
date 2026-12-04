/**
 * App\Models\TailscaleChange (app/Models/TailscaleChange.php), table `tailscale_changes`.
 *
 * Putting a machine on a tailnet, or taking it off: a one-off key, a job on
 * the machine, then the device found (or deleted) through the API.
 * AdvanceTailnetChange moves it on a step at a time. The key itself is never
 * kept; only its id, so it can be revoked.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';
import type { BelongsTo } from '@/server/orm/relations';
import { Integration } from './Integration';
import { Machine } from './Machine';
import { User } from './User';

export interface TailscaleChangeAttributes {
    id: number;
    integration_id: number;
    machine_id: number;
    user_id: number | null;
    /** join or leave */
    kind: string;
    /** running, done or failed */
    state: string;
    /** install, connect, logout, remove or delete */
    step: string;
    /** the commands were shown to run by hand instead */
    manual: boolean;
    hostname: string;
    tags: string[] | null;
    key_id: string | null;
    key_expires_at: Carbon | null;
    /** the daemon job being waited on */
    job_id: string | null;
    device_id: string | null;
    result: Record<string, unknown> | null;
    error: string | null;
    checks: number;
    step_started_at: Carbon | null;
    finished_at: Carbon | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface TailscaleChange extends TailscaleChangeAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class TailscaleChange extends Model {
    static override table = 'tailscale_changes';
    static override phpClass = 'App\\Models\\TailscaleChange';
    static override guarded = [];
    static override casts = {
        manual: 'boolean',
        tags: 'array',
        result: 'array',
        key_expires_at: 'datetime',
        step_started_at: 'datetime',
        finished_at: 'datetime',
    } as const;

    static readonly JOIN = 'join';
    static readonly LEAVE = 'leave';
    static readonly RUNNING = 'running';

    active(): boolean {
        return this.state === TailscaleChange.RUNNING;
    }

    integration(): BelongsTo<Integration> {
        return this.belongsTo(Integration, 'integration_id', 'id');
    }

    machine(): BelongsTo<Machine> {
        return this.belongsTo(Machine, 'machine_id', 'id');
    }

    user(): BelongsTo<User> {
        return this.belongsTo(User, 'user_id', 'id');
    }
}
