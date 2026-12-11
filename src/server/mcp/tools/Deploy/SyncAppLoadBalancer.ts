/** App\Mcp\Tools\Deploy\SyncAppLoadBalancer (sync_app_load_balancer). */
import { AppVersionController } from '@/server/http/controllers/AppVersionController';
import { Activity } from '@/server/models/Activity';
import { AppScaling } from '@/server/support/Deploys/AppScaling';
import { AppLoadBalancing } from '@/server/support/Deploys/LoadBalancing/AppLoadBalancing';
import { isRuntimeException } from '@/server/support/Deploys/php';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool } from '../../Tool';
import { ToolError } from '../../ToolError';
import { Deploys } from './Deploys';

export class SyncAppLoadBalancer extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Deploy\\SyncAppLoadBalancer';

    name(): string {
        return 'sync_app_load_balancer';
    }

    title(): string {
        return 'Sync an app’s load balancer';
    }

    description(): string {
        return 'Reconciles an app’s configured load balancer with its current live origins, replica weights, and health check settings.';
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
            throw new ToolError(`${app} wasn’t deployed from code, so it has no load balancer.`);
        }

        let row;
        try {
            row = await AppLoadBalancing.make().sync(machine, app, context.user);
        } catch (e) {
            if (isRuntimeException(e)) throw new ToolError(e.message);
            throw e;
        }

        await Activity.record(context.workspace, 'app.load_balancer', app, machine, context.user, {
            driver: row.driver,
            mode: row.mode,
            state: row.state,
        });

        const fresh = (await machine.fresh()) ?? machine;

        return {
            machine: { id: fresh.id, name: fresh.name },
            app,
            loadBalancer: (await AppScaling.props(fresh, app)).loadBalancer,
        };
    }
}
