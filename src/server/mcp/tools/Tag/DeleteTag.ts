/** App\Mcp\Tools\Tag\DeleteTag (delete_tag): delete a tag everywhere, once confirmed. */
import { Tags } from '@/server/support/Tags/Tags';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool } from '../../Tool';
import { ServerWork } from '../Machine/ServerWork';
import { TagRefs } from './TagRefs';

export class DeleteTag extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Tag\\DeleteTag';

    name(): string {
        return 'delete_tag';
    }

    title(): string {
        return 'Delete a tag';
    }

    description(): string {
        return 'Deletes a tag. The machines and projects it was on stay as they are without it; policy rules and status pages that followed it stop following it, so machines can move to another policy. Ask the person before deleting, then pass confirm set to the tag’s name exactly.';
    }

    override inputSchema(): JsonSchema {
        return Schema.object(
            {
                tag: TagRefs.schema(),
                confirm: Schema.confirm('the tag’s name'),
            },
            ['tag', 'confirm'],
        );
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    override destructive(): boolean {
        return true;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(args, {
            tag: ['required'],
            confirm: ['nullable', 'string', 'max:200'],
        });
        const tag = await TagRefs.find(context, data.tag);
        ServerWork.confirm(data, tag.name, 'tag');

        const present = await TagRefs.present(tag, context);
        await Tags.delete(tag);
        await context.record('tag.delete', tag.name);

        return { deleted: present };
    }
}
