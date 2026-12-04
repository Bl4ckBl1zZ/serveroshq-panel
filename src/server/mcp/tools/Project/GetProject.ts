/** App\Mcp\Tools\Project\GetProject (get_project): one project as its page shows it. */
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { Tool } from '../../Tool';
import { Projects } from './Projects';

export class GetProject extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Project\\GetProject';

    name(): string {
        return 'get_project';
    }

    title(): string {
        return 'Get a project';
    }

    description(): string {
        return 'One project as its page shows it: its environments, its parts (apps and resources, with their machine and whether they’re running), the connections between apps and resources (their state, and the names of the settings each wrote into the app), and its private network on each machine.';
    }

    override inputSchema(): JsonSchema {
        return Schema.object({ project: Projects.schema() }, ['project']);
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(args, { project: ['required', 'string', 'max:80'] });

        return Projects.view(context, await Projects.find(context, data.project));
    }
}
