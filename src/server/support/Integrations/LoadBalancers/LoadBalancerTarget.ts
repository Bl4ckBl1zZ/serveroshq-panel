/** App\Support\Integrations\LoadBalancers\LoadBalancerTarget: one backend server or IP behind a cloud provider load balancer. */
export class LoadBalancerTarget {
    constructor(
        readonly machineId: number,
        readonly name: string,
        readonly address: string,
        readonly port: number = 443,
        readonly providerServerId: string | null = null,
        readonly weight: number = 1,
    ) {}
}
