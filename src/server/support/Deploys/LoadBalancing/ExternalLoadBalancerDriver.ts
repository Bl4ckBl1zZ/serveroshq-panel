/**
 * App\Support\Deploys\LoadBalancing\ExternalLoadBalancerDriver: bring your own load balancer
 * (HAProxy, nginx, Bunny, custom DNS). Shows the live origins, their weights, the health check
 * path and copyable config snippets for every machine serving the app.
 */
import { AppLoadBalancer } from '@/server/models/AppLoadBalancer';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import { AppDeploys } from '@/server/support/Deploys/AppDeploys';
import { DeployRequest } from '@/server/support/Deploys/DeployRequest';
import { type DriverAvailability, LoadBalancerDriver } from './LoadBalancerDriver';
import type { LoadBalancerOrigin } from './LoadBalancerOrigin';
import { LoadBalancerSyncResult } from './LoadBalancerSyncResult';

type Bag = Record<string, unknown>;

/** The app's plain domains from its spec. */
export async function specDomains(entry: Machine, app: string): Promise<{ spec: Bag; domains: string[] }> {
    const spec = (await AppDeploys.spec(entry, app)) ?? {};
    const list = Array.isArray(spec.domains) ? spec.domains : spec.domains && typeof spec.domains === 'object' ? Object.values(spec.domains) : [];
    return { spec, domains: DeployRequest.plainDomains(list.filter((d) => typeof d === 'string')) };
}

export class ExternalLoadBalancerDriver extends LoadBalancerDriver {
    static readonly phpClass = 'App\\Support\\Deploys\\LoadBalancing\\ExternalLoadBalancerDriver';
    static readonly KEY = 'external';

    key(): string {
        return ExternalLoadBalancerDriver.KEY;
    }

    name(): string {
        return LoadBalancerDriver.t('External load balancer');
    }

    description(): string {
        return LoadBalancerDriver.t('Use your own load balancer or DNS. ServerOS lists each machine’s address, weight, health path and ready-to-copy configs.');
    }

    override needsMultiEntry(): boolean {
        return true;
    }

     
    async available(): Promise<DriverAvailability> {
        return { usable: true, reason: null, details: {} };
    }

    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    async sync(lb: AppLoadBalancer, entry: Machine, app: string, origins: LoadBalancerOrigin[], user: User | null = null): Promise<LoadBalancerSyncResult> {
        const { domains } = await specDomains(entry, app);

        return new LoadBalancerSyncResult({ state: AppLoadBalancer.ACTIVE, mode: ExternalLoadBalancerDriver.KEY, hostname: domains[0] ?? null });
    }

    override async props(lb: AppLoadBalancer, entry: Machine, app: string, origins: LoadBalancerOrigin[]): Promise<Bag> {
        const { spec, domains } = await specDomains(entry, app);
        const domain = domains[0] ?? 'app.example.com';
        const health = spec.health && typeof spec.health === 'object' ? (spec.health as Bag) : {};
        const healthPath = typeof health.path === 'string' && health.path !== '' ? health.path : '/';
        const expected = typeof health.expected_status === 'number' && Number.isInteger(health.expected_status) && health.expected_status > 0 ? health.expected_status : 200;

        const dnsRecords: Bag[] = [];
        const haproxyLines = [
            `backend serveros_${app}`,
            '    mode http',
            '    balance roundrobin',
            `    option httpchk GET ${healthPath}`,
            `    http-check send hdr Host ${domain}`,
            `    http-check expect status ${expected}`,
        ];
        const nginxLines = [`upstream serveros_${app} {`];

        for (const origin of origins) {
            if (!origin.healthy) continue;
            const addr = origin.address;
            if (addr === null || addr === '') continue;
            const type = addr.includes(':') ? 'AAAA' : 'A';
            dnsRecords.push({ type, name: domain, value: addr, machine: origin.machineName, weight: Math.max(1, origin.replicas) });
            const safeName = origin.machineName.replace(/[^A-Za-z0-9_-]/g, '-') || `node-${origin.machineId}`;
            const weight = Math.max(1, origin.replicas);
            const hostPort = addr.includes(':') ? `[${addr}]:443` : `${addr}:443`;
            haproxyLines.push(
                `    server ${safeName} ${hostPort} ssl verify required ca-file /etc/ssl/certs/ca-certificates.crt sni str(${domain}) verifyhost ${domain} weight ${weight} check inter 15s fall 3 rise 2`,
            );
            nginxLines.push(`    server ${hostPort} weight=${weight} max_fails=3 fail_timeout=15s;`);
        }

        nginxLines.push('}');
        nginxLines.push(
            `server {\n    listen 443 ssl;\n    server_name ${domain};\n    location / {\n        proxy_pass https://serveros_${app};\n        proxy_ssl_server_name on;\n        proxy_ssl_name ${domain};\n        proxy_ssl_verify on;\n        proxy_set_header Host ${domain};\n        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;\n        proxy_set_header X-Forwarded-Proto https;\n    }\n}`,
        );

        return { healthPath, expectedStatus: expected, dnsRecords, haproxy: haproxyLines.join('\n'), nginx: nginxLines.join('\n') };
    }
}
