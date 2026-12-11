/** App\Mcp\Tools\Deploy\ProvisionElasticWorker (provision_elastic_worker). */
import { AppVersionController } from '@/server/http/controllers/AppVersionController';
import { AppScaling } from '@/server/support/Deploys/AppScaling';
import { ElasticNodes } from '@/server/support/Deploys/ElasticNodes';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool } from '../../Tool';
import { ToolError } from '../../ToolError';
import { Deploys } from './Deploys';

export class ProvisionElasticWorker extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Deploy\\ProvisionElasticWorker';

    name(): string {
        return 'provision_elastic_worker';
    }

    title(): string {
        return 'Provision a cloud worker server for an app';
    }

    description(): string {
        return 'Creates one new cloud worker server using the app’s saved elastic scaling configuration (enforcing max_nodes and hourly_cap). Check with the person first: this creates a billed cloud server.';
    }

    override inputSchema(): JsonSchema {
        return Schema.object({
            machine: Schema.machine(),
            app: Schema.string('The app: the name it was deployed as (like shop), or app:<name>.', null, 300),
        }, ['machine', 'app']);
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(args, { machine: ['required', Deploys.reference()], app: ['required', Deploys.reference()] } as never);
        const machine = await context.machine(data.machine);
        const app = await Deploys.appName(context, machine, data.app);
        if ((await AppVersionController.lastDeployOf(machine, app)) === null) {
            throw new ToolError(`${app} wasn’t deployed from code.`);
        }

        const result = await ElasticNodes.make().provision(machine, app, context.user, 'mcp');
        if (!result.created) {
            throw new ToolError(result.reason ?? 'Couldn’t start a cloud worker right now.');
        }

        const fresh = (await machine.fresh()) ?? machine;

        return {
            machine: { id: fresh.id, name: fresh.name },
            app,
            worker: result.node?.only(['id', 'name', 'server_id', 'location', 'server_type', 'state']) ?? null,
            elastic: (await AppScaling.props(fresh, app)).elastic,
        };
    }
}
