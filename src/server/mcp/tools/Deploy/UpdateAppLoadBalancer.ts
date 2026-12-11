/** App\Mcp\Tools\Deploy\UpdateAppLoadBalancer (update_app_load_balancer). */
import { AppVersionController } from '@/server/http/controllers/AppVersionController';
import { ValidationException } from '@/server/laravel/validation';
import { AppScaling } from '@/server/support/Deploys/AppScaling';
import { AppLoadBalancing } from '@/server/support/Deploys/LoadBalancing/AppLoadBalancing';
import { CloudflareLoadBalancerDriver } from '@/server/support/Deploys/LoadBalancing/CloudflareLoadBalancerDriver';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool } from '../../Tool';
import { ToolError } from '../../ToolError';
import { Deploys } from './Deploys';

const FIELDS = [
    'driver', 'steering', 'session_affinity', 'tls_mode', 'edge_nodes',
    'integration_id', 'region', 'protocol', 'force_dns_fallback', 'clear_origin_ca',
];

export class UpdateAppLoadBalancer extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Deploy\\UpdateAppLoadBalancer';

    name(): string {
        return 'update_app_load_balancer';
    }

    title(): string {
        return 'Configure an app’s load balancer';
    }

    description(): string {
        return 'Configures and syncs an app’s load balancer driver (entry_proxy, cloudflare, edge_proxy, cloud_lb, external, or an extension driver). For Cloudflare, supports full Load Balancing or automatic free proxied multi-origin DNS fallback and Origin TLS modes.';
    }

    override inputSchema(): JsonSchema {
        return Schema.object({
            machine: Schema.machine(),
            app: Schema.string('The app: the name it was deployed as (like shop), or app:<name>.', null, 300),
            driver: Schema.string('Load balancer driver key (entry_proxy, cloudflare, edge_proxy, cloud_lb, external, or extension key).', null, 64),
            steering: Schema.string('Cloudflare steering policy.', [...CloudflareLoadBalancerDriver.STEERING_POLICIES]),
            session_affinity: Schema.string('Cloudflare session affinity.', [...CloudflareLoadBalancerDriver.SESSION_AFFINITIES]),
            tls_mode: Schema.string('Origin TLS mode for multi-entry setups.', [...CloudflareLoadBalancerDriver.TLS_MODES]),
            edge_nodes: Schema.array(Schema.integer('Machine id for edge_proxy.'), 'Edge proxy machine ids.', 20),
            integration_id: Schema.integer('Connected cloud account id for cloud_lb.', 1),
            region: Schema.string('Cloud provider region for cloud_lb.', null, 80),
            protocol: Schema.string('Cloud load balancer protocol.', ['http', 'tcp']),
            force_dns_fallback: Schema.boolean('Force free proxied multi-origin DNS on Cloudflare.'),
            clear_origin_ca: Schema.boolean('Remove stored Origin CA certificate and key.'),
        }, ['machine', 'app', 'driver']);
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(args, { machine: ['required', Deploys.reference()], app: ['required', Deploys.reference()] } as never);
        const machine = await context.machine(data.machine);
        const app = await Deploys.appName(context, machine, data.app);
        if ((await AppVersionController.lastDeployOf(machine, app)) === null) {
            throw new ToolError(`${app} wasn’t deployed from code, so it has no load balancer settings.`);
        }

        const input = Object.fromEntries(Object.entries(args).filter(([key]) => FIELDS.includes(key)));
        try {
            await AppLoadBalancing.make().save(machine, app, input, context.user);
        } catch (e) {
            if (e instanceof ValidationException) throw new ToolError(Object.values(e.errors).map((m) => String(m[0])).join(' '));
            throw e;
        }

        const fresh = (await machine.fresh()) ?? machine;

        return {
            machine: { id: fresh.id, name: fresh.name },
            app,
            loadBalancer: (await AppScaling.props(fresh, app)).loadBalancer,
        };
    }
}
