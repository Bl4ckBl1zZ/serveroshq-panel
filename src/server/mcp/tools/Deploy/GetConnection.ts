/** App\Mcp\Tools\Deploy\GetConnection (get_connection). */
import { WorkspacePermission } from '@/server/enums/WorkspacePermission';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { DaemonFacts } from '@/server/support/DaemonFacts';
import { Connections } from '@/server/support/Projects/Connections';
import type { McpContext } from '../../McpContext';
import { Scopes } from '../../Scopes';
import { ToolError } from '../../ToolError';
import { DeployTool } from './DeployTool';
import { Deploys } from './Deploys';

export class GetConnection extends DeployTool {
    static override phpClass = 'App\\Mcp\\Tools\\Deploy\\GetConnection';
    protected readonly toolName = 'get_connection';

    override scope(): string {
        return Scopes.WRITE;
    }

    override permission(): WorkspacePermission {
        return WorkspacePermission.ManageMachines;
    }

    override idempotent(): boolean {
        return true;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(args, { machine: ['required', Deploys.reference()], service: ['required', 'string', 'max:63'] } as never);
        const machine = await context.machine(data.machine);
        const name = String(data.service).trim();
        const connections = Connections.make();

        const deploy = await Deploys.lastDeploy(machine, name);
        const template = deploy !== null ? connections.templateOf(deploy) : null;
        if (deploy === null || template === null) {
            throw new ToolError(
                `“${name}” on ${machine.name} isn’t a database or cache ServerOS deployed from a template, so its connection settings aren’t known. Ask the person for them, or deploy one with deploy_template.`,
            );
        }

        AuditContext.nothingChanged();
        const bridge = Boolean(Connections.TEMPLATES[template]?.bridge ?? false);
        const host = bridge ? DaemonFacts.dockerBridge((machine.facts ?? {}) as never) : '127.0.0.1';
        const spec = ((deploy.command ?? {}) as Record<string, unknown>).job;

        return {
            machine: { id: machine.id, name: machine.name },
            service: name,
            template,
            host,
            env: connections.env(template, (spec ?? {}) as Record<string, unknown>, host),
            note: bridge
                ? 'For apps on this machine. Give these to the app as they are; never show the password.'
                : 'It only listens on the machine itself, so apps in containers can’t reach it at 127.0.0.1. Tell the person.',
        };
    }
}
