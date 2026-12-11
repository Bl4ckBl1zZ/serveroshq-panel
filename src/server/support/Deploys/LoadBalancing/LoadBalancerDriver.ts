/**
 * App\Support\Deploys\LoadBalancing\LoadBalancerDriver (app/Support/Deploys/LoadBalancing/LoadBalancerDriver.php):
 * the contract for any load balancing strategy, built in or added by a package through
 * `extensions().addLoadBalancerDriver()` (a partner's native load balancer, say).
 */
import { __, type Replace } from '@/server/laravel/translator';
import type { AppLoadBalancer } from '@/server/models/AppLoadBalancer';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { LoadBalancerOrigin } from './LoadBalancerOrigin';
import type { LoadBalancerSyncResult } from './LoadBalancerSyncResult';

/** What available() answers: whether the driver can be used for the app now, why not, and what the picker needs. */
export interface DriverAvailability {
    usable: boolean;
    reason: string | null;
    details: Record<string, unknown>;
}

export abstract class LoadBalancerDriver {
    /** Stable key kept in machines.app_settings[<app>].scaling.lb.driver. */
    abstract key(): string;

    /** Short name shown in the Scaling tab. */
    abstract name(): string;

    /** Plain, short description shown under the picker. */
    abstract description(): string;

    /**
     * Whether this driver can be used for the app right now, why not when it can't, and any
     * extra metadata the UI needs (the detected Cloudflare mode, eligible edge machines, or
     * connected cloud accounts).
     */
    abstract available(entry: Machine, app: string): Promise<DriverAvailability>;

    /** Whether the other machines must also serve the app's domains through their own proxy (multi-entry) instead of `elsewhere: true`. */
    needsMultiEntry(): boolean {
        return false;
    }

    /** Reconciles the load balancer with the app's current live origins. */
    abstract sync(lb: AppLoadBalancer, entry: Machine, app: string, origins: LoadBalancerOrigin[], user?: User | null): Promise<LoadBalancerSyncResult>;

    /** Tears down what ServerOS made for this app when scaling turns off, the driver changes, or the app is removed. */
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    async remove(lb: AppLoadBalancer, entry: Machine, app: string, user: User | null = null): Promise<void> {}

    /** Extra read-only props shown on the Scaling tab (copyable HAProxy or nginx snippets, the Cloudflare mode, a cloud load balancer's address). */
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    async props(lb: AppLoadBalancer, entry: Machine, app: string, origins: LoadBalancerOrigin[]): Promise<Record<string, unknown>> {
        return {};
    }

    protected static t(text: string, replace: Replace = {}): string {
        const line = __(text, replace);
        return typeof line === 'string' ? line : text;
    }
}
