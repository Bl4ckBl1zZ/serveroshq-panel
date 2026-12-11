/**
 * App\Support\Deploys\LoadBalancing\LoadBalancerOrigin: one machine serving copies of an app that
 * a load balancer spreads traffic across.
 */
export class LoadBalancerOrigin {
    /** @param ports local ports exposed on the project's private network */
    constructor(
        readonly machineId: number,
        readonly machineName: string,
        readonly address: string | null,
        readonly port: number,
        readonly replicas: number,
        readonly weight: number,
        readonly tunnelTarget: string | null = null,
        readonly wireguardIp: string | null = null,
        readonly ports: number[] = [],
        readonly isEntry: boolean = false,
        readonly healthy: boolean = true,
    ) {}

    /** Where an external or Cloudflare load balancer reaches this machine. */
    publicTarget(): string | null {
        return this.tunnelTarget ?? this.address;
    }

    toArray(): Record<string, unknown> {
        return {
            machineId: this.machineId,
            machineName: this.machineName,
            address: this.address,
            port: this.port,
            replicas: this.replicas,
            weight: this.weight,
            tunnelTarget: this.tunnelTarget,
            wireguardIp: this.wireguardIp,
            ports: this.ports,
            isEntry: this.isEntry,
            healthy: this.healthy,
        };
    }
}
