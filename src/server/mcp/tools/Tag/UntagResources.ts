/** App\Mcp\Tools\Tag\UntagResources (untag_resources): take tags off machines or projects. */
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { Tags, type TagType } from '@/server/support/Tags/Tags';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool } from '../../Tool';
import { TagRefs } from './TagRefs';

export class UntagResources extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Tag\\UntagResources';

    name(): string {
        return 'untag_resources';
    }

    title(): string {
        return 'Take tags off machines or projects';
    }

    description(): string {
        return 'Takes tags off machines or projects (type machine or project; resources and tags by id or name). The tags themselves stay; delete_tag removes one everywhere.';
    }

    override inputSchema(): JsonSchema {
        return Schema.object(
            {
                type: Schema.string('What to untag.', Object.keys(Tags.TYPES)),
                resources: Schema.array(Schema.string('A machine or project: its id or name.', null, 255), 'The machines or projects.', 500),
                tags: Schema.array(TagRefs.schema('A tag: its id or name.'), 'The tags to take off.', 100),
            },
            ['type', 'resources', 'tags'],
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
            type: ['required', 'in:' + Object.keys(Tags.TYPES).join(',')],
            resources: ['required', 'array', 'list', 'min:1', 'max:500'],
            tags: ['required', 'array', 'list', 'min:1', 'max:100'],
        });
        const type = data.type as TagType;
        const ids = await TagRefs.resources(context, type, data.resources as unknown[]);
        const tags = await Tags.resolve(context.workspace, data.tags as unknown[]);

        const changed = await Tags.change(context.workspace, type, ids, null, null, tags);
        if (changed === 0) {
            AuditContext.nothingChanged();
        } else {
            await context.record('tags.assign', null, null, { type, count: changed, removed: tags.map((tag) => tag.name).join(', ') });
        }

        return { changed };
    }
}
