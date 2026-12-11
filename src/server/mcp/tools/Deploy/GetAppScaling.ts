/** App\Mcp\Tools\Deploy\GetAppScaling (get_app_scaling). */
import { AppVersionController } from '@/server/http/controllers/AppVersionController';
import { AppScaling } from '@/server/support/Deploys/AppScaling';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { Tool } from '../../Tool';
import { ToolError } from '../../ToolError';
import { Deploys } from './Deploys';

export class GetAppScaling extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Deploy\\GetAppScaling';

    name(): string {
        return 'get_app_scaling';
    }

    title(): string {
        return 'Get an app’s scaling, load balancer, and cloud workers';
    }

    description(): string {
        return 'Returns how an app is scaled (off, manual, or automatic), its running copies across machines, CPU/memory/RPS/p95 usage, load balancer driver and live origins, elastic cloud workers pool, and recent scaling log entries.';
    }

    override inputSchema(): JsonSchema {
        return Schema.object({
            machine: Schema.machine(),
            app: Schema.string('The app: the name it was deployed as (like shop), or app:<name>.', null, 300),
        }, ['machine', 'app']);
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(args, { machine: ['required', Deploys.reference()], app: ['required', Deploys.reference()] } as never);
        const machine = await context.machine(data.machine);
        const app = await Deploys.appName(context, machine, data.app);
        if ((await AppVersionController.lastDeployOf(machine, app)) === null) {
            throw new ToolError(`${app} wasn’t deployed from code, so it has no scaling settings.`);
        }

        return {
            machine: { id: machine.id, name: machine.name },
            app,
            scaling: await AppScaling.props(machine, app),
        };
    }
}
