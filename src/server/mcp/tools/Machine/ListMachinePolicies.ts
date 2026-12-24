/** App\Mcp\Tools\Machine\ListMachinePolicies (app/Mcp/Tools/Machine/ListMachinePolicies.php). */
import { MachinePolicies } from '@/server/support/Machines/MachinePolicies';
import { MachinePolicyRefs } from './MachinePolicyRefs';
import type { McpContext } from '../../McpContext';
import type { JsonSchema } from '../../Schema';
import { Tool, type ToolResult } from '../../Tool';

export class ListMachinePolicies extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Machine\\ListMachinePolicies';

    name(): string {
        return "list_machine_policies";
    }

    title(): string {
        return "List machine policies";
    }

    description(): string {
        return "Lists the workspace’s machine policies: named sets of what a machine’s daemon does. Each has discovery (finds running services on its own), logs (sends service logs), logIpMasking (off, partial or hash), securityWatch (reads SSH settings and failed sign-ins), errorReports (the daemon sends its crash and error reports, scrubbed), statusPageNewServices (a new status page shows services as they’re found), dockerCleanup (off: Docker clean-up is refused on its machines, so images no container uses stay) and updates (automatic, or approve to wait for someone to install each one), plus how many machines follow it. A machine follows its own policy, else the first policy (by position) whose appliesTo rules match it, else the default (one is marked default). Health (CPU, memory, disk, network) is always sent. Use a policy’s id or name with add_machine or update_machine.";
    }

    override inputSchema(): JsonSchema {
        return {"type": "object", "properties": {}, "additionalProperties": false} as JsonSchema;
    }

    async handle(context: McpContext, _args: Record<string, unknown>): Promise<ToolResult> {
        await MachinePolicies.defaultFor(context.workspace);
        const policies = await context.workspace.machinePolicies().orderByDesc('is_default').orderBy('position').orderBy('id').get();
        const out: Record<string, unknown>[] = [];
        for (const policy of policies) out.push(await MachinePolicyRefs.present(policy, await (await MachinePolicies.following(policy)).count()));

        return { policies: out, url: context.url('/settings/machine-policies') };
    }
}
