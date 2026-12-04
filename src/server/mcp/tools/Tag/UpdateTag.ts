/** App\Mcp\Tools\Tag\UpdateTag (update_tag): rename a tag or change its color or description. */
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { Tags } from '@/server/support/Tags/Tags';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool } from '../../Tool';
import { ToolError } from '../../ToolError';
import { TagRefs } from './TagRefs';

export class UpdateTag extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Tag\\UpdateTag';

    name(): string {
        return 'update_tag';
    }

    title(): string {
        return 'Change a tag';
    }

    description(): string {
        return 'Renames a tag and/or changes its color or description. Leave out what shouldn’t change; an empty description clears it. Everything tagged keeps the tag, and policy rules and status pages that follow it keep following it. To fold one tag into another, use merge_tags.';
    }

    override inputSchema(): JsonSchema {
        return Schema.object(
            {
                tag: TagRefs.schema(),
                name: Schema.string('A new name.', null, Tags.MAX_NAME),
                color: Schema.string('A new color.', [...Tags.COLORS]),
                description: Schema.string('A new description; empty to clear it.', null, Tags.MAX_DESCRIPTION),
            },
            ['tag'],
        );
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    override idempotent(): boolean {
        return true;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(args, {
            tag: ['required'],
            name: ['sometimes', 'required', 'string', 'max:' + Tags.MAX_NAME],
            color: ['sometimes', 'required', 'in:' + Tags.COLORS.join(',')],
            description: ['sometimes', 'nullable', 'string', 'max:' + Tags.MAX_DESCRIPTION],
        });
        const changes = Object.fromEntries(Object.entries(data).filter(([key]) => ['name', 'color', 'description'].includes(key)));
        if (Object.keys(changes).length === 0) {
            throw new ToolError('Give a new name, color or description: there’s nothing to change.');
        }

        const tag = await TagRefs.find(context, data.tag);
        const before = tag.name;
        const fields = await Tags.update(tag, changes);
        if (fields.length === 0) {
            AuditContext.nothingChanged();
        } else {
            const meta: Record<string, unknown> = {};
            if (before !== tag.name) meta.from = before;
            const joined = fields.join(', ');
            if (joined !== '') meta.fields = joined;
            await context.record('tag.update', tag.name, null, meta);
        }

        return { tag: await TagRefs.present(tag, context), changed: fields };
    }
}
