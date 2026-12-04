/** App\Mcp\Tools\Workspace\GetWorkspace (get_workspace): start here. */
import { Plan } from '@/server/enums/Plan';
import { WorkspacePermission } from '@/server/enums/WorkspacePermission';
import { WorkspaceRole } from '@/server/enums/WorkspaceRole';
import { StatusPage } from '@/server/models/StatusPage';
import type { WorkspaceStatusPage } from '@/server/models/WorkspaceStatusPage';
import { WorkspaceHealth } from '@/server/support/Health/WorkspaceHealth';
import { McpUsage } from '@/server/support/Mcp/McpUsage';
import type { McpContext } from '../../McpContext';
import { Scopes } from '../../Scopes';
import { Tool } from '../../Tool';

export class GetWorkspace extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Workspace\\GetWorkspace';

    private readonly health = new WorkspaceHealth();

    name(): string {
        return 'get_workspace';
    }

    title(): string {
        return 'Get the workspace';
    }

    description(): string {
        return (
            'Start here. Returns the workspace (name, plan, trial, and `aiToolCalls`: tool calls used this month, the month’s limit (null for unlimited) and when it resets), who you are acting as and their role, what this connection may do (read, make changes, run commands), and counts of machines, services, monitors, workflows and status pages, with the panel URL. ' +
            '`counts.needsAttention` is how many critical and warning items the Home’s “Needs attention” list has (list_issues lists them). To find something by name use search; for what changed recently, get_activity.'
        );
    }

    async handle(context: McpContext): Promise<Record<string, unknown>> {
        const workspace = context.workspace;
        const machines = await workspace.machines().get();
        const plan = workspace.effectivePlan();
        const role = await workspace.roleOf(context.user);

        const can: string[] = [];
        for (const permission of WorkspacePermission.cases()) {
            if (await context.can(permission)) can.push(permission);
        }

        let services = 0;
        for (const machine of machines) services += (await context.services(machine)).length;
        const fleet = await workspace.related<WorkspaceStatusPage | null>('fleetStatusPage');
        const statusPages = (machines.length === 0 ? 0 : await StatusPage.query().whereIn('machine_id', machines.map((m) => m.id)).count()) + (fleet ? 1 : 0);
        const issues = await this.health.issues(workspace, machines);

        return {
            workspace: {
                id: workspace.id,
                name: workspace.name,
                slug: workspace.slug,
                url: context.url('/'),
                plan: plan === null ? null : Plan.label(plan),
                onTrial: workspace.onTrial(),
                trialEndsAt: workspace.onTrial() ? (workspace.trial_ends_at?.toIso8601String() ?? null) : null,
                machineLimit: workspace.machineLimit(),
                aiToolCalls: {
                    used: await McpUsage.used(workspace),
                    limit: await McpUsage.limit(workspace),
                    resetsAt: McpUsage.resetsAt().toIso8601String(),
                },
            },
            you: {
                name: context.user.name,
                email: context.user.email,
                role: role === null ? null : WorkspaceRole.label(role),
                can,
            },
            connection: {
                name: await context.client(),
                scopes: context.scopes(),
                canMakeChanges: context.allows(Scopes.WRITE),
                canRunCommands: context.allows(Scopes.COMMANDS),
                experimental: 'MCP in ServerOS is experimental. Confirm destructive actions with the person before taking them.',
            },
            counts: {
                machines: machines.length,
                machinesOnline: machines.filter((m) => m.isOnline()).length,
                services,
                monitors: await workspace.monitors().count(),
                workflows: await workspace.workflows().count(),
                statusPages,
                needsAttention: issues.filter((issue) => issue.severity !== WorkspaceHealth.NOTICE).length,
            },
        };
    }
}
