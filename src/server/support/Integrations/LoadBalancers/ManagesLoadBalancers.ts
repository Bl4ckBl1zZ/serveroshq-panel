/**
 * App\Support\Integrations\LoadBalancers\ManagesLoadBalancers: a cloud provider that can create,
 * update the targets of, and delete native load balancers (Hetzner, DigitalOcean, Vultr, AWS).
 * Every method throws IntegrationFailed with a message a person can act on.
 */
import type { Integration } from '@/server/models/Integration';
import type { Provider } from '../Provider';
import type { LoadBalancerSpec } from './LoadBalancerSpec';
import type { ProvisionedLoadBalancer } from './ProvisionedLoadBalancer';

export interface ManagesLoadBalancers {
    /** Regions where this account can create load balancers. */
    loadBalancerRegions(integration: Integration): Promise<{ id: string; name: string }[]>;

    /** Creates a new load balancer at the provider with the given targets. */
    createLoadBalancer(integration: Integration, spec: LoadBalancerSpec): Promise<ProvisionedLoadBalancer>;

    /** Reconciles targets and health checks on an existing load balancer. */
    syncLoadBalancer(
        integration: Integration,
        externalId: string,
        spec: LoadBalancerSpec,
        poolId?: string | null,
        monitorId?: string | null,
        meta?: Record<string, unknown>,
    ): Promise<ProvisionedLoadBalancer>;

    /** Deletes a load balancer ServerOS created. Missing resources are ignored. */
    deleteLoadBalancer(
        integration: Integration,
        externalId: string,
        region: string,
        poolId?: string | null,
        monitorId?: string | null,
        meta?: Record<string, unknown>,
    ): Promise<void>;
}

/** `$provider instanceof ManagesLoadBalancers`. */
export function managesLoadBalancers(provider: Provider | null | undefined): provider is Provider & ManagesLoadBalancers {
    return provider != null && provider.implements('ManagesLoadBalancers');
}
