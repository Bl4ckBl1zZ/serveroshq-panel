/** App\Mcp\Tools\Project\CreateProject (create_project): an empty project with its Production environment. */
import { ProjectActions } from '@/server/support/Projects/ProjectActions';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool } from '../../Tool';
import { Projects } from './Projects';

export class CreateProject extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Project\\CreateProject';

    name(): string {
        return 'create_project';
    }

    title(): string {
        return 'Create a project';
    }

    description(): string {
        return 'Creates an empty project, with a Production environment, as New project on the Projects page does. Then put what’s already deployed on it with add_to_project, add a database or cache with add_project_resource, and connect the app with connect_project_app.';
    }

    override inputSchema(): JsonSchema {
        return Schema.object({ name: Schema.string('What to call it, like Shop.', null, 80) }, ['name']);
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(args, { name: ['required', 'string', 'max:80'] });
        const project = await ProjectActions.make().create(context.workspace, context.user, String(data.name));

        return Projects.view(context, project);
    }
}
