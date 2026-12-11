/**
 * App\Support\Integrations\LoadBalancers\LoadBalancerLeftBehind: creating a load balancer failed
 * part way, and what it had made couldn't be undone either. `left` names what still exists at the
 * provider, so the panel keeps it and deletes it later instead of forgetting a billed resource.
 */
import type { IntegrationFailed } from '../IntegrationFailed';
import type { ProvisionedLoadBalancer } from './ProvisionedLoadBalancer';

export class LoadBalancerLeftBehind extends Error {
    static readonly phpClass = 'App\\Support\\Integrations\\LoadBalancers\\LoadBalancerLeftBehind';

    constructor(
        readonly failure: IntegrationFailed,
        readonly left: ProvisionedLoadBalancer,
    ) {
        super(failure.message, { cause: failure });
        this.name = 'LoadBalancerLeftBehind';
    }
}
