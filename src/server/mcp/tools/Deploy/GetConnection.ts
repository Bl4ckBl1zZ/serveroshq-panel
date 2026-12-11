/** App\Mcp\Tools\Deploy\GetConnection (get_connection). */
import { WorkspacePermission } from '@/server/enums/WorkspacePermission';
import type { Workspace } from '@/server/models/Workspace';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { DaemonFacts } from '@/server/support/DaemonFacts';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { SecretReferences } from '@/server/support/Integrations/OpenBao/SecretReferences';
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

        // With no OpenBao connected, bao:// is a plain value, as it is when deployed.
        const openBao = await SecretReferences.usedBy(await machine.related<Workspace>('workspace'));
        let env: Record<string, string>;
        try {
            env = connections.env(template, (spec ?? {}) as Record<string, unknown>, host, openBao);
        } catch (e) {
            if (e instanceof RuntimeException) throw new ToolError(e.message);
            throw e;
        }
        const references = openBao ? Object.keys(env).filter((key) => SecretReferences.isReference(env[key])) : [];

        return {
            machine: { id: machine.id, name: machine.name },
            service: name,
            template,
            host,
            env,
            note: bridge
                ? 'For apps on this machine. Give these to the app as they are; never show the password.'
                : 'It only listens on the machine itself, so apps in containers can’t reach it at 127.0.0.1. Tell the person.',
            // A reference is passed on as it is: the app's machine fetches the value when it deploys, and ServerOS never sees it.
            ...(references.length === 0
                ? {}
                : {
                      secretReferences: {
                          settings: references,
                          note: 'These point at a secret in the workspace’s OpenBao (bao://mount/secret#key), not a value. Give them to the app as they are: its machine fetches the value when it deploys. A connection URL built from one is left out, since ServerOS never has the value to put in it.',
                      },
                  }),
        };
    }
}
