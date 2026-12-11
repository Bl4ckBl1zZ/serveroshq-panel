/**
 * App\Models\AppLoadBalancer (app/Models/AppLoadBalancer.php), table `app_load_balancers`.
 *
 * Load balancing state for one app across its serving machines (AppLoadBalancing).
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';
import type { BelongsTo } from '@/server/orm/relations';
import { Integration } from './Integration';
import { Machine } from './Machine';
import { Workspace } from './Workspace';

export interface AppLoadBalancerAttributes {
    id: number;
    /** null once its machine is gone and only its cleanup is left */
    machine_id: number | null;
    workspace_id: number | null;
    service: string;
    driver: string;
    mode: string | null;
    integration_id: number | null;
    external_id: string | null;
    pool_id: string | null;
    monitor_id: string | null;
    region: string | null;
    hostname: string | null;
    address: string | null;
    origins: Record<string, unknown>[] | null;
    config: Record<string, unknown> | null;
    secrets: Record<string, string> | null;
    state: string;
    error: string | null;
    synced_at: Carbon | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface AppLoadBalancer extends AppLoadBalancerAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class AppLoadBalancer extends Model {
    static override table = 'app_load_balancers';
    static override phpClass = 'App\\Models\\AppLoadBalancer';
    static override guarded = [];
    static override hidden = ['secrets'];
    static override casts = {
        origins: 'array',
        config: 'array',
        secrets: 'encrypted:array',
        synced_at: 'datetime',
    } as const;

    static readonly IDLE = 'idle';
    static readonly SYNCING = 'syncing';
    static readonly ACTIVE = 'active';
    static readonly DEGRADED = 'degraded';
    static readonly FAILED = 'failed';
    static readonly REMOVING = 'removing';

    machine(): BelongsTo<Machine> {
        return this.belongsTo(Machine, 'machine_id', 'id');
    }

    workspace(): BelongsTo<Workspace> {
        return this.belongsTo(Workspace, 'workspace_id', 'id');
    }

    integration(): BelongsTo<Integration> {
        return this.belongsTo(Integration, 'integration_id', 'id');
    }

    hasOriginCa(): boolean {
        const secrets = this.secrets ?? {};
        const cert = secrets.origin_ca_cert;
        const key = secrets.origin_ca_key;
        return typeof cert === 'string' && cert.trim() !== '' && typeof key === 'string' && key.trim() !== '';
    }
}
