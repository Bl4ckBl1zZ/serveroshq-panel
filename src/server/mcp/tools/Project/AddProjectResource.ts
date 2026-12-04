/** App\Mcp\Tools\Project\AddProjectResource (add_project_resource): deploys a new database, cache, storage or websockets for a project. */
import { Connections } from '@/server/support/Projects/Connections';
import { ProjectActions } from '@/server/support/Projects/ProjectActions';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool } from '../../Tool';
import { Projects } from './Projects';

export class AddProjectResource extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Project\\AddProjectResource';

    name(): string {
        return 'add_project_resource';
    }

    title(): string {
        return 'Deploy a new database or cache for a project';
    }

    description(): string {
        return 'Deploys a NEW, empty resource for a project on a machine, as the project page’s toolbar does: a database (Postgres), a cache (Valkey), object storage (MinIO) or websockets (Soketi), with generated passwords. Once it’s up, every app in the environment is connected to it: its settings go into the app, which deploys again. It runs on their real machine, so check with the person first. Only when the person wants a new one: to use a database or cache that’s already running (list_deploys shows them), use add_to_project and then connect_project_app instead.';
    }

    override inputSchema(): JsonSchema {
        return Schema.object(
            {
                project: Projects.schema(),
                kind: Schema.string('What to add.', Object.keys(Connections.DEFAULTS)),
                machine: Schema.machine('The machine to deploy it on: its id or name.'),
                environment: Projects.environmentSchema(),
            },
            ['project', 'kind', 'machine'],
        );
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(args, {
            project: ['required', 'string', 'max:80'],
            kind: ['required', 'string', `in:${Object.keys(Connections.DEFAULTS).join(',')}`],
            machine: ['required'],
            environment: ['nullable', 'string', 'max:40'],
        });
        const project = await Projects.find(context, data.project);
        const machine = await context.machine(data.machine);
        const node = await ProjectActions.make().addResource(project, context.user, String(data.kind), machine, await Projects.environment(project, data.environment ?? null));

        return {
            added: { id: node.id, name: node.name, kind: node.kind, template: node.template },
            next: 'It deploys now; the apps in the environment are connected to it once it’s up (get_project shows each connection’s state).',
            project: await Projects.view(context, project),
        };
    }
}
