/** App\Support\Integrations\LoadBalancers\LoadBalancerSpec: what a cloud provider load balancer should look like. */
import type { LoadBalancerTarget } from './LoadBalancerTarget';

export class LoadBalancerSpec {
    constructor(
        readonly name: string,
        readonly region: string,
        readonly targets: LoadBalancerTarget[],
        readonly healthPath: string = '/',
        readonly healthPort: number = 80,
        readonly protocol: string = 'http',
        readonly listenPort: number = 80,
        readonly targetPort: number = 80,
        readonly hostname: string | null = null,
        readonly type: string | null = null,
    ) {}
}
