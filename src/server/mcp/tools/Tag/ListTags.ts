/** App\Mcp\Tools\Tag\ListTags (list_tags): the workspace's tags, with how much carries each. */
import type { Tag } from '@/server/models/Tag';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { Tool } from '../../Tool';
import { TagRefs } from './TagRefs';

export class ListTags extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Tag\\ListTags';

    name(): string {
        return 'list_tags';
    }

    title(): string {
        return 'List tags';
    }

    description(): string {
        return 'Lists the workspace’s tags: words people put on machines and projects to sort and filter them, like client-acme or edge. A name with a colon, like team:infra, is scoped: a machine or project has one tag per scope at most. Each tag has its id, name, scope, color, description and how many machines and projects carry it; give with_members for which ones. Machine policies and the fleet status page can follow tags.';
    }

    override inputSchema(): JsonSchema {
        return Schema.object({
            with_members: Schema.boolean('Also list the machines and projects each tag is on.'),
        });
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const members = Boolean(args.with_members ?? false);
        const tags: Record<string, unknown>[] = [];
        for (const tag of (await context.workspace.tags().get()) as Tag[]) {
            tags.push(await TagRefs.present(tag, context, members));
        }

        return { tags, url: context.url('/settings/tags') };
    }
}
