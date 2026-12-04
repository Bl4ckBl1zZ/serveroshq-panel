/** App\Mcp\Tools\Tag\CreateTag (create_tag). */
import { Tags } from '@/server/support/Tags/Tags';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool } from '../../Tool';
import { TagRefs } from './TagRefs';

export class CreateTag extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Tag\\CreateTag';

    name(): string {
        return 'create_tag';
    }

    title(): string {
        return 'Create a tag';
    }

    description(): string {
        return (
            'Creates a tag. A name (up to ' +
            Tags.MAX_NAME +
            ' characters, no commas; unique in the workspace, any case), an optional color (' +
            Tags.COLORS.join(', ') +
            '; one is picked from the name without it) and an optional description. A name with a colon, like team:infra, is scoped: a machine or project has one tag per scope at most. Use tag_resources to put it on machines or projects; it also makes tags that don’t exist yet.'
        );
    }

    override inputSchema(): JsonSchema {
        return Schema.object(
            {
                name: Schema.string('The tag’s name.', null, Tags.MAX_NAME),
                color: Schema.string('Its color.', [...Tags.COLORS]),
                description: Schema.string('What it’s for (up to ' + Tags.MAX_DESCRIPTION + ' characters).', null, Tags.MAX_DESCRIPTION),
            },
            ['name'],
        );
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(args, {
            name: ['required', 'string', 'max:' + Tags.MAX_NAME],
            color: ['sometimes', 'nullable', 'in:' + Tags.COLORS.join(',')],
            description: ['sometimes', 'nullable', 'string', 'max:' + Tags.MAX_DESCRIPTION],
        });

        const tag = await Tags.create(context.workspace, String(data.name), (data.color as string | null | undefined) ?? null, (data.description as string | null | undefined) ?? null);
        await context.record('tag.create', tag.name);

        return { tag: await TagRefs.present(tag, context) };
    }
}
