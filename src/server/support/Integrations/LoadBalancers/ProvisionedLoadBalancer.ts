/** App\Support\Integrations\LoadBalancers\ProvisionedLoadBalancer: a load balancer created or updated at a cloud provider (Hetzner, DigitalOcean, Vultr, AWS). */
export class ProvisionedLoadBalancer {
    constructor(
        readonly id: string,
        readonly region: string,
        readonly address: string | null,
        readonly poolId: string | null = null,
        readonly monitorId: string | null = null,
        readonly meta: Record<string, unknown> = {},
    ) {}
}
