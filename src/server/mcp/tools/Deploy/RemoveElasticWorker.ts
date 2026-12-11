/** App\Mcp\Tools\Deploy\RemoveElasticWorker (remove_elastic_worker). */
import { AppVersionController } from '@/server/http/controllers/AppVersionController';
import { AppElasticNode } from '@/server/models/AppElasticNode';
import { AppScaling } from '@/server/support/Deploys/AppScaling';
import { ElasticNodes } from '@/server/support/Deploys/ElasticNodes';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool } from '../../Tool';
import { ToolError } from '../../ToolError';
import { Deploys } from './Deploys';

export class RemoveElasticWorker extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Deploy\\RemoveElasticWorker';

    name(): string {
        return 'remove_elastic_worker';
    }

    title(): string {
        return 'Drain and delete an elastic cloud worker server';
    }

    description(): string {
        return 'Drains any running copies off an app’s elastic cloud worker server and deletes the cloud VM at the provider. Ask the person before calling: deleting the server cannot be undone.';
    }

    override inputSchema(): JsonSchema {
        return Schema.object({
            machine: Schema.machine(),
            app: Schema.string('The app: the name it was deployed as (like shop), or app:<name>.', null, 300),
            worker: Schema.integer('The elastic worker id (as get_app_scaling shows in elastic.nodes).', 1),
        }, ['machine', 'app', 'worker']);
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    override destructive(): boolean {
        return true;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(args, { machine: ['required', Deploys.reference()], app: ['required', Deploys.reference()], worker: ['required', 'integer', 'min:1'] } as never);
        const machine = await context.machine(data.machine);
        const app = await Deploys.appName(context, machine, data.app);
        if ((await AppVersionController.lastDeployOf(machine, app)) === null) {
            throw new ToolError(`${app} wasn’t deployed from code.`);
        }

        const workerId = Math.trunc(Number(data.worker));
        const row = await AppElasticNode.query()
            .where('machine_id', machine.id)
            .where('service', app)
            .find(workerId);
        if (row === null) {
            throw new ToolError(`No elastic cloud worker #${String(data.worker)} belongs to ${app}.`);
        }

        const deletedNow = await ElasticNodes.make().terminate(row, context.user, 'mcp');
        const fresh = (await machine.fresh()) ?? machine;
        await row.refresh();

        return {
            machine: { id: fresh.id, name: fresh.name },
            app,
            workerId: row.id,
            deletedNow,
            state: row.state,
            elastic: (await AppScaling.props(fresh, app)).elastic,
        };
    }
}
