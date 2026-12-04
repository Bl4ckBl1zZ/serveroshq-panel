/** App\Mcp\Tools\Machine\GetPackageRollout (app/Mcp/Tools/Machine/GetPackageRollout.php). */
import { PackageRollout } from '@/server/models/PackageRollout';
import { PackageRollouts } from '@/server/support/Machines/PackageRollouts';
import { ToolError } from '../../ToolError';
import type { McpContext } from '../../McpContext';
import type { JsonSchema } from '../../Schema';
import { Tool, type ToolResult } from '../../Tool';

export class GetPackageRollout extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Machine\\GetPackageRollout';

    name(): string {
        return "get_package_rollout";
    }

    title(): string {
        return "Get an OS updates rollout";
    }

    description(): string {
        return "Follows a rollout of operating system updates (from create_package_rollout or the Updates page): its state (pending, running, done, failed or cancelled), its plan (packages, latest or exact versions, batch size, stop on failure, restarts, when), how many machines are finished, and each machine’s state (pending, running, done, failed, skipped) with what happened in words. Leave rollout out for the 20 latest rollouts, without their machines.";
    }

    override inputSchema(): JsonSchema {
        return {"type": "object", "properties": {"rollout": {"type": "integer", "description": "The rollout id. Leave out to list the latest.", "minimum": 1}}, "additionalProperties": false} as JsonSchema;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<ToolResult> {
        const data = await this.validate(args, { rollout: ['sometimes', 'nullable', 'integer', 'min:1'] });
        const query = () => PackageRollout.query().where('workspace_id', context.workspace.id);

        if (data.rollout === undefined || data.rollout === null) {
            const rollouts = await query().with('creator').orderByDesc('id').limit(20).get();
            const out: Record<string, unknown>[] = [];
            for (const r of rollouts) out.push(await PackageRollouts.summary(r));

            return { rollouts: out, url: context.url('/updates?view=rollouts') };
        }

        const rollout = await query().whereKey(Math.trunc(Number(data.rollout))).first();
        if (rollout === null) {
            throw new ToolError(`No rollout #${data.rollout} in ${context.workspace.name}. Leave rollout out to list them.`);
        }

        return { rollout: await PackageRollouts.detail(rollout), url: context.url('/updates?view=rollouts') };
    }
}
