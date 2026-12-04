/** App\Mcp\Tools\Project\ConnectProjectApp (connect_project_app): connects an app to a resource on its project. */
import { ProjectActions } from '@/server/support/Projects/ProjectActions';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool } from '../../Tool';
import { Projects } from './Projects';

export class ConnectProjectApp extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Project\\ConnectProjectApp';

    name(): string {
        return 'connect_project_app';
    }

    title(): string {
        return 'Connect an app to a database';
    }

    description(): string {
        return 'Connects an app on a project to a database, cache, storage or websockets on the same project and environment, as drawing a line between them on the project page does: ServerOS writes the resource’s settings (host, port, user, password, URL) into the app and deploys it again, across machines through the project’s private network when they’re on different ones. The app restarts with a new release, so check with the person first.';
    }

    override inputSchema(): JsonSchema {
        return Schema.object(
            {
                project: Projects.schema(),
                app: Schema.string('The app: its id or name on the project.', null, 63),
                resource: Schema.string('The database, cache, storage or websockets: its id or name on the project.', null, 63),
                environment: Projects.environmentSchema(),
            },
            ['project', 'app', 'resource'],
        );
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(args, {
            project: ['required', 'string', 'max:80'],
            app: ['required', 'string', 'max:63'],
            resource: ['required', 'string', 'max:63'],
            environment: ['nullable', 'string', 'max:40'],
        });
        const project = await Projects.find(context, data.project);
        const environment = await Projects.environment(project, data.environment ?? null);
        const link = await ProjectActions.make().link(
            project,
            context.user,
            await Projects.node(project, data.app, environment),
            await Projects.node(project, data.resource, environment),
        );

        return {
            connection: { id: link.id, state: link.state, error: link.error, settings: link.env ?? [] },
            next: link.state === 'applied' ? 'The app deploys again with the settings.' : 'It’s waiting: the resource or the private network isn’t up yet, and it connects by itself once they are.',
            project: await Projects.view(context, project),
        };
    }
}
