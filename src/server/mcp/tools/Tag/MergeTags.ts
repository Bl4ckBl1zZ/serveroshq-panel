/** App\Mcp\Tools\Tag\MergeTags (merge_tags): fold one tag into another. */
import { Tags } from '@/server/support/Tags/Tags';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool } from '../../Tool';
import { TagRefs } from './TagRefs';

export class MergeTags extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Tag\\MergeTags';

    name(): string {
        return 'merge_tags';
    }

    title(): string {
        return 'Merge two tags';
    }

    description(): string {
        return 'Folds one tag into another: everything tagged with `tag` gets `into`, policy rules and status pages that followed `tag` follow `into`, and `tag` is deleted. Useful for duplicates like prod and production.';
    }

    override inputSchema(): JsonSchema {
        return Schema.object(
            {
                tag: TagRefs.schema('The tag to fold in and delete: its id or name.'),
                into: TagRefs.schema('The tag that stays: its id or name.'),
            },
            ['tag', 'into'],
        );
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    override destructive(): boolean {
        return true;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(args, { tag: ['required'], into: ['required'] });
        const from = await TagRefs.find(context, data.tag);
        const into = await TagRefs.find(context, data.into);

        await Tags.merge(from, into);
        await context.record('tag.merge', into.name, null, { from: from.name });

        return { merged: from.name, tag: await TagRefs.present(await into.refresh(), context) };
    }
}
