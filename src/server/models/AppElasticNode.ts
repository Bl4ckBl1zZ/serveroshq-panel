/**
 * App\Models\AppElasticNode (app/Models/AppElasticNode.php), table `app_elastic_nodes`.
 *
 * A cloud server provisioned automatically for an app's elastic scaling pool (ElasticNodes).
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';
import type { BelongsTo } from '@/server/orm/relations';
import { Integration } from './Integration';
import { IntegrationOperation } from './IntegrationOperation';
import { Machine } from './Machine';

export interface AppElasticNodeAttributes {
    id: number;
    /** null once the app's machine is gone and only its cleanup is left */
    machine_id: number | null;
    service: string;
    integration_id: number;
    integration_operation_id: number | null;
    node_machine_id: number | null;
    server_id: string;
    name: string;
    location: string;
    server_type: string;
    hourly_cost: number | null;
    currency: string | null;
    state: string;
    error: string | null;
    /** when it failed, kept after its server is deleted */
    failed_at: Carbon | null;
    idle_since: Carbon | null;
    ready_at: Carbon | null;
    terminated_at: Carbon | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface AppElasticNode extends AppElasticNodeAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class AppElasticNode extends Model {
    static override table = 'app_elastic_nodes';
    static override phpClass = 'App\\Models\\AppElasticNode';
    static override fillable = [
        'machine_id',
        'service',
        'integration_id',
        'integration_operation_id',
        'node_machine_id',
        'server_id',
        'name',
        'location',
        'server_type',
        'hourly_cost',
        'currency',
        'state',
        'error',
        'failed_at',
        'idle_since',
        'ready_at',
        'terminated_at',
    ];
    static override casts = {
        hourly_cost: 'float',
        idle_since: 'immutable_datetime',
        ready_at: 'immutable_datetime',
        terminated_at: 'immutable_datetime',
        failed_at: 'immutable_datetime',
    } as const;

    static readonly PROVISIONING = 'provisioning';
    static readonly JOINING_NETWORK = 'joining_network';
    static readonly READY = 'ready';
    static readonly DRAINING = 'draining';
    static readonly CLEANUP_PENDING = 'cleanup_pending';
    static readonly TERMINATING = 'terminating';
    static readonly TERMINATED = 'terminated';
    static readonly FAILED = 'failed';

    /** States that count against an app's max_nodes ceiling and hourly cap. */
    static readonly ACTIVE: readonly string[] = [
        AppElasticNode.PROVISIONING,
        AppElasticNode.JOINING_NETWORK,
        AppElasticNode.READY,
        AppElasticNode.DRAINING,
        AppElasticNode.CLEANUP_PENDING,
        AppElasticNode.TERMINATING,
    ];

    /** States representing a worker still being booted or wired up. */
    static readonly IN_FLIGHT: readonly string[] = [AppElasticNode.PROVISIONING, AppElasticNode.JOINING_NETWORK];

    machine(): BelongsTo<Machine> {
        return this.belongsTo(Machine, 'machine_id', 'id');
    }

    node(): BelongsTo<Machine> {
        return this.belongsTo(Machine, 'node_machine_id', 'id');
    }

    integration(): BelongsTo<Integration> {
        return this.belongsTo(Integration, 'integration_id', 'id');
    }

    operation(): BelongsTo<IntegrationOperation> {
        return this.belongsTo(IntegrationOperation, 'integration_operation_id', 'id');
    }

    active(): boolean {
        return AppElasticNode.ACTIVE.includes(this.state);
    }
}
