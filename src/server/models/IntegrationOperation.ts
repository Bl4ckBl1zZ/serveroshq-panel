/**
 * App\Models\IntegrationOperation (app/Models/IntegrationOperation.php), table `integration_operations`.
 *
 * A change at a provider that takes more than one call, like making a server
 * or resizing one. AdvanceIntegrationOperation moves it on a step at a time.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';
import type { BelongsTo } from '@/server/orm/relations';
import { Integration } from './Integration';
import { Machine } from './Machine';
import { User } from './User';

export interface IntegrationOperationAttributes {
    id: number;
    integration_id: number;
    machine_id: number | null;
    user_id: number | null;
    /** create or resize */
    kind: string;
    server_id: string | null;
    /** queued, running, done or failed */
    state: string;
    step: string | null;
    input: Record<string, unknown> | null;
    result: Record<string, unknown> | null;
    /** the provider's action being waited on */
    action_id: string | null;
    checks: number;
    error: string | null;
    step_started_at: Carbon | null;
    finished_at: Carbon | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface IntegrationOperation extends IntegrationOperationAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class IntegrationOperation extends Model {
    static override table = 'integration_operations';
    static override phpClass = 'App\\Models\\IntegrationOperation';
    static override guarded = [];
    static override casts = {
        input: 'array',
        result: 'array',
        step_started_at: 'datetime',
        finished_at: 'datetime',
    } as const;

    static readonly ACTIVE = ['queued', 'running'] as const;

    integration(): BelongsTo<Integration> {
        return this.belongsTo(Integration, 'integration_id', 'id');
    }

    machine(): BelongsTo<Machine> {
        return this.belongsTo(Machine, 'machine_id', 'id');
    }

    user(): BelongsTo<User> {
        return this.belongsTo(User, 'user_id', 'id');
    }

    active(): boolean {
        return (IntegrationOperation.ACTIVE as readonly string[]).includes(this.state);
    }
}
