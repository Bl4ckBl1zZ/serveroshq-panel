/** App\Mcp\Tools\Project\ListProjects (list_projects): the workspace's projects, filtered by tags. */
import type { Project } from '@/server/models/Project';
import type { ProjectNode } from '@/server/models/ProjectNode';
import type { Tag } from '@/server/models/Tag';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { Tool } from '../../Tool';
import { TagRefs } from '../Tag/TagRefs';

export class ListProjects extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Project\\ListProjects';

    name(): string {
        return 'list_projects';
    }

    title(): string {
        return 'List projects';
    }

    description(): string {
        return 'Lists the workspace’s projects. A project groups an app with the databases, caches, storage and websockets it uses, possibly across machines (joined by a private network of their own), and wires their connection settings into the app; it can have environments like Staging copied from Production. Returns each project’s id, name, tags, how many apps and resources it has, and its address. Filter by tags (any of them, or all with match "all").';
    }

    override inputSchema(): JsonSchema {
        return Schema.object({
            tags: Schema.array(Schema.string('A tag: its id or name.', null, 100), 'Only projects with these tags.', 30),
            match: Schema.string('With tags: any (the default) or all of them.', ['any', 'all']),
        });
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(args, {
            tags: ['sometimes', 'array', 'list', 'max:30'],
            match: ['sometimes', 'nullable', 'in:any,all'],
        });
        const query = context.workspace.projects().with('nodes', 'tags').withCount('environments').latest();
        const ids: number[] = [];
        for (const tag of (Array.isArray(data.tags) ? data.tags : []) as unknown[]) {
            ids.push((await TagRefs.find(context, tag)).id);
        }
        if (ids.length > 0 && (data.match ?? 'any') === 'all') {
            for (const id of ids) query.whereHas('tags', (q) => q.where('tags.id', id));
        } else if (ids.length > 0) {
            query.whereHas('tags', (q) => q.whereIn('tags.id', ids));
        }

        return {
            projects: ((await query.get()) as Project[]).map((project) => {
                const nodes = project.getRelation<ProjectNode[]>('nodes');
                return {
                    id: project.uid,
                    name: project.name,
                    tags: project.getRelation<Tag[]>('tags').map((tag) => tag.name),
                    apps: nodes.filter((node) => node.kind === 'app').length,
                    resources: nodes.filter((node) => node.kind !== 'app').length,
                    environments: Number(project.attr('environments_count') ?? 0),
                    url: context.url(`/projects/${project.uid}`),
                };
            }),
            url: context.url('/projects'),
        };
    }
}
