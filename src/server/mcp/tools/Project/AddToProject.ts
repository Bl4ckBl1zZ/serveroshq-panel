/** App\Mcp\Tools\Project\AddToProject (add_to_project): puts something ServerOS deployed on a project. */
import { ProjectActions } from '@/server/support/Projects/ProjectActions';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool } from '../../Tool';
import { ToolError } from '../../ToolError';
import { Projects } from './Projects';

const quote = (s: string): string => s.replace(/[.\\+*?[^\]$(){}=!<>|:\-#/]/g, '\\$&');

export class AddToProject extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Project\\AddToProject';

    name(): string {
        return 'add_to_project';
    }

    title(): string {
        return 'Add a deploy to a project';
    }

    description(): string {
        return 'Puts something already deployed by ServerOS on a project: an app, or a database, cache, storage or websockets from a template. It keeps running where it is; nothing restarts. Give the machine and the name it was deployed as (list_deploys shows them). Adding the same thing twice does nothing. To connect an app to a database, then call connect_project_app.';
    }

    override inputSchema(): JsonSchema {
        return Schema.object(
            {
                project: Projects.schema(),
                machine: Schema.machine(),
                service: Schema.string('The name it was deployed as, like shop or postgres.', null, 63),
                environment: Projects.environmentSchema(),
            },
            ['project', 'machine', 'service'],
        );
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    private static deployName(names: string[], given: string): string {
        given = given.trim();
        for (const name of names) {
            if (name.toLowerCase() === given.toLowerCase()) return name;
        }
        for (const name of names) {
            if (new RegExp(`^\\/?serveros-${quote(name)}(-[a-z0-9_]+-\\d+|-[0-9a-f]{12}(?:-b)?)$`, 'i').test(given)) return name;
        }

        return given;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(args, {
            project: ['required', 'string', 'max:80'],
            machine: ['required'],
            service: ['required', 'string', 'max:63'],
            environment: ['nullable', 'string', 'max:40'],
        });
        const actions = ProjectActions.make();
        const project = await Projects.find(context, data.project);
        const machine = await context.machine(data.machine);
        const deployed = await actions.deployed(machine);
        const service = AddToProject.deployName(
            deployed.map((d) => d.name),
            String(data.service),
        );
        if (!deployed.some((d) => d.name === service)) {
            const names = deployed.map((d) => d.name).join(', ');
            throw new ToolError(
                `“${service}” isn’t something ServerOS deployed on ${machine.name}, or it isn’t there any more.${names !== '' ? ` What can be added: ${names}.` : ' Nothing on it can be added yet.'}`,
            );
        }

        const node = await actions.addExisting(project, context.user, machine, service, await Projects.environment(project, data.environment ?? null));

        return { added: { id: node.id, name: node.name, kind: node.kind }, project: await Projects.view(context, project) };
    }
}
