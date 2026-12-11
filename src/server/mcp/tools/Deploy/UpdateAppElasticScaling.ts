/** App\Mcp\Tools\Deploy\UpdateAppElasticScaling (update_app_elastic_scaling). */
import { AppVersionController } from '@/server/http/controllers/AppVersionController';
import { ValidationException } from '@/server/laravel/validation';
import { AppScaling } from '@/server/support/Deploys/AppScaling';
import { ElasticNodes } from '@/server/support/Deploys/ElasticNodes';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool } from '../../Tool';
import { ToolError } from '../../ToolError';
import { Deploys } from './Deploys';

const FIELDS = [
    'enabled', 'integration_id', 'location', 'server_type', 'image',
    'min_nodes', 'max_nodes', 'idle_minutes', 'hourly_cap',
];

export class UpdateAppElasticScaling extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Deploy\\UpdateAppElasticScaling';

    name(): string {
        return 'update_app_elastic_scaling';
    }

    title(): string {
        return 'Configure automatic cloud workers for an app';
    }

    description(): string {
        return 'Configures elastic cloud-server auto-provisioning (Hetzner, DigitalOcean, Vultr, AWS) for a scaled app, including region, server size, warm standby min_nodes, hard max_nodes ceiling, idle teardown minutes, and optional hourly spend cap.';
    }

    override inputSchema(): JsonSchema {
        return Schema.object({
            machine: Schema.machine(),
            app: Schema.string('The app: the name it was deployed as (like shop), or app:<name>.', null, 300),
            enabled: Schema.boolean('Enable or disable automatic cloud worker provisioning.'),
            integration_id: Schema.integer('Connected cloud account id.', 1),
            location: Schema.string('Provider region or location code (e.g. fsn1, nyc3, eu-west-2).', null, 80),
            server_type: Schema.string('Provider server size or instance type (e.g. cx22, s-2vcpu-4gb, t3.small).', null, 80),
            image: Schema.string('Optional OS image id (blank picks Ubuntu automatically).', null, 120),
            min_nodes: Schema.integer('Warm standby cloud workers to keep ready.', 0, ElasticNodes.MAX_NODES),
            max_nodes: Schema.integer('Maximum cloud workers allowed for this app.', 1, ElasticNodes.MAX_NODES),
            idle_minutes: Schema.integer('Idle minutes with zero copies before draining and deleting a worker.', ElasticNodes.MIN_IDLE_MINUTES, ElasticNodes.MAX_IDLE_MINUTES),
            hourly_cap: { type: 'number', description: 'Optional maximum hourly spend cap in the cloud account’s currency.', minimum: 0.001, maximum: 10000 },
        }, ['machine', 'app', 'enabled']);
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(args, { machine: ['required', Deploys.reference()], app: ['required', Deploys.reference()] } as never);
        const machine = await context.machine(data.machine);
        const app = await Deploys.appName(context, machine, data.app);
        if ((await AppVersionController.lastDeployOf(machine, app)) === null) {
            throw new ToolError(`${app} wasn’t deployed from code, so it can’t use cloud workers.`);
        }

        const input = Object.fromEntries(Object.entries(args).filter(([key]) => FIELDS.includes(key)));
        try {
            await ElasticNodes.make().save(machine, app, input, context.user);
        } catch (e) {
            if (e instanceof ValidationException) throw new ToolError(Object.values(e.errors).map((m) => String(m[0])).join(' '));
            throw e;
        }

        const fresh = (await machine.fresh()) ?? machine;

        return {
            machine: { id: fresh.id, name: fresh.name },
            app,
            elastic: (await AppScaling.props(fresh, app)).elastic,
        };
    }
}
