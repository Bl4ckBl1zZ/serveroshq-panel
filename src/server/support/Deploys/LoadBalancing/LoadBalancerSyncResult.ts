/**
 * App\Support\Deploys\LoadBalancing\LoadBalancerSyncResult: what a LoadBalancerDriver.sync() call
 * did, saved onto the app's AppLoadBalancer row.
 *
 * PHP's named constructor arguments are one options object here:
 *
 *   new LoadBalancerSyncResult({ state: AppLoadBalancer.FAILED, error: 'No origins.' })
 */
import { AppLoadBalancer } from '@/server/models/AppLoadBalancer';

export interface LoadBalancerSyncResultInit {
    state?: string;
    mode?: string | null;
    integrationId?: number | null;
    externalId?: string | null;
    poolId?: string | null;
    monitorId?: string | null;
    region?: string | null;
    hostname?: string | null;
    address?: string | null;
    error?: string | null;
    /** merged into app_load_balancers.config */
    config?: Record<string, unknown>;
    /** proxy jobs (DaemonJob ids) the sync sent, which a roll waits for */
    jobs?: string[];
}

export class LoadBalancerSyncResult {
    readonly state: string;
    readonly mode: string | null;
    readonly integrationId: number | null;
    readonly externalId: string | null;
    readonly poolId: string | null;
    readonly monitorId: string | null;
    readonly region: string | null;
    readonly hostname: string | null;
    readonly address: string | null;
    readonly error: string | null;
    readonly config: Record<string, unknown>;
    readonly jobs: string[];

    constructor(init: LoadBalancerSyncResultInit = {}) {
        this.state = init.state ?? AppLoadBalancer.ACTIVE;
        this.mode = init.mode ?? null;
        this.integrationId = init.integrationId ?? null;
        this.externalId = init.externalId ?? null;
        this.poolId = init.poolId ?? null;
        this.monitorId = init.monitorId ?? null;
        this.region = init.region ?? null;
        this.hostname = init.hostname ?? null;
        this.address = init.address ?? null;
        this.error = init.error ?? null;
        this.config = init.config ?? {};
        this.jobs = init.jobs ?? [];
    }
}
